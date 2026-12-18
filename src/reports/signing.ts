import { createHash } from "node:crypto";
import { canonicalize } from "../canonical.js";
import { getPublicKeyAsync, signAsync, verifyAsync } from "@noble/ed25519";

export type SignatureBlock = {
  alg: "Ed25519";
  kid: string;
  canonicalization: "RFC8785";
  value: string;
};

export type SignedDocument = Record<string, unknown> & { signature: SignatureBlock };

export function signingKid(publicKey: Uint8Array): string {
  const digest = createHash("sha256").update(publicKey).digest("hex").slice(0, 16);
  return `rpt-${digest}`;
}

export async function publicKeyOf(privateKey: Uint8Array): Promise<Uint8Array> {
  return getPublicKeyAsync(privateKey);
}

export function canonicalJson(value: unknown): string {
  const canonical = canonicalize(value);
  if (!canonical) {
    throw new Error("Value could not be canonicalized. Remove undefined values before signing.");
  }
  return canonical;
}

export async function signDocument(
  unsigned: Record<string, unknown>,
  privateKey: Uint8Array,
): Promise<SignedDocument> {
  if ("signature" in unsigned) {
    throw new Error("Refusing to sign a document that already has a signature field.");
  }
  const publicKey = await publicKeyOf(privateKey);
  const kid = signingKid(publicKey);
  const body = { ...unsigned, kid };
  const canonical = canonicalJson(body);
  const signature = await signAsync(new TextEncoder().encode(canonical), privateKey);
  return {
    ...body,
    signature: {
      alg: "Ed25519",
      kid,
      canonicalization: "RFC8785",
      value: Buffer.from(signature).toString("hex"),
    },
  };
}

export async function verifyDocument(
  document: Record<string, unknown>,
  publicKey: Uint8Array,
): Promise<{ valid: boolean; reason: string | null }> {
  const signature = document.signature;
  if (!signature || typeof signature !== "object") {
    return { valid: false, reason: "Document has no signature." };
  }
  const block = signature as Partial<SignatureBlock>;
  if (block.alg !== "Ed25519" || block.canonicalization !== "RFC8785" || typeof block.value !== "string") {
    return { valid: false, reason: "Signature block is not an Ed25519 RFC8785 signature." };
  }
  const kid = signingKid(publicKey);
  if (block.kid !== kid || document.kid !== kid) {
    return { valid: false, reason: "Signature key id does not match this server's report key." };
  }
  const { signature: _ignored, ...rest } = document;
  void _ignored;
  let canonical: string;
  try {
    canonical = canonicalJson(rest);
  } catch {
    return { valid: false, reason: "Document could not be canonicalized." };
  }
  try {
    const ok = await verifyAsync(Buffer.from(block.value, "hex"), new TextEncoder().encode(canonical), publicKey);
    return ok ? { valid: true, reason: null } : { valid: false, reason: "Signature did not verify." };
  } catch {
    return { valid: false, reason: "Signature bytes could not be checked." };
  }
}

export function publicJwk(publicKey: Uint8Array, kid: string): Record<string, string> {
  return {
    kty: "OKP",
    crv: "Ed25519",
    alg: "EdDSA",
    use: "sig",
    kid,
    x: Buffer.from(publicKey).toString("base64url"),
  };
}

export function publicKeyHex(publicKey: Uint8Array): string {
  return Buffer.from(publicKey).toString("hex");
}
