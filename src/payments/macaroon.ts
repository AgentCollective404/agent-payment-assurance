import { createHmac, timingSafeEqual } from "node:crypto";
import { base64urlDecodeString, base64urlEncodeString } from "../ids.js";

export type MacaroonClaims = {
  v: 0;
  payment_hash: string;
  caveats: string[];
  iat: string;
};

function signPayload(payload: string, rootKey: Uint8Array): Buffer {
  return createHmac("sha256", rootKey).update(payload).digest();
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function mintMacaroon(claims: MacaroonClaims, rootKey: Uint8Array): string {
  const payload = base64urlEncodeString(JSON.stringify(claims));
  const sig = signPayload(payload, rootKey).toString("base64url");
  return `${payload}.${sig}`;
}

export function readMacaroon(token: string, rootKey: Uint8Array): MacaroonClaims | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  let provided: Buffer;
  try {
    provided = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  const expected = signPayload(payload, rootKey);
  if (!safeEqual(provided, expected)) return null;
  try {
    const parsed: unknown = JSON.parse(base64urlDecodeString(payload));
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (record.v !== 0) return null;
    if (typeof record.payment_hash !== "string") return null;
    if (typeof record.iat !== "string") return null;
    if (!Array.isArray(record.caveats) || !record.caveats.every((item) => typeof item === "string")) {
      return null;
    }
    return {
      v: 0,
      payment_hash: record.payment_hash,
      caveats: record.caveats,
      iat: record.iat,
    };
  } catch {
    return null;
  }
}

export function caveatValue(caveats: string[], name: string): string | null {
  const prefix = `${name}=`;
  const found = caveats.find((item) => item.startsWith(prefix));
  return found ? found.slice(prefix.length) : null;
}

export function caveatValues(caveats: string[], name: string): string[] {
  const prefix = `${name}=`;
  return caveats.filter((item) => item.startsWith(prefix)).map((item) => item.slice(prefix.length));
}
