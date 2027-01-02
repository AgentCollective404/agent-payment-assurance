import { createPrivateKey, sign } from "node:crypto";

function base64url(value: Buffer | string): string {
  const buffer = typeof value === "string" ? Buffer.from(value) : value;
  return buffer.toString("base64url");
}

export function cdpJwt(input: {
  apiKeyId: string;
  apiKeySecret: string;
  method: string;
  host: string;
  path: string;
  nowSec?: number;
}): string {
  const secret = Buffer.from(input.apiKeySecret, "base64");
  if (secret.length !== 64) {
    throw new Error("CDP_API_KEY_SECRET must be a base64 Ed25519 key.");
  }
  const now = input.nowSec ?? Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "EdDSA", typ: "JWT", kid: input.apiKeyId, nonce: base64url(Buffer.from(String(now))) }));
  const claims = base64url(
    JSON.stringify({
      sub: input.apiKeyId,
      iss: "cdp",
      aud: ["cdp_service"],
      nbf: now,
      exp: now + 120,
      uri: `${input.method.toUpperCase()} ${input.host}${input.path}`,
    }),
  );
  const key = createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), secret.subarray(0, 32)]),
    format: "der",
    type: "pkcs8",
  });
  const signature = sign(null, Buffer.from(`${header}.${claims}`), key);
  return `${header}.${claims}.${base64url(signature)}`;
}

export function cdpFacilitatorAuth(apiKeyId: string, apiKeySecret: string, facilitatorUrl: string) {
  const url = new URL(facilitatorUrl);
  return {
    authorization: async (method: string, path: string) =>
      cdpJwt({
        apiKeyId,
        apiKeySecret,
        method,
        host: url.host,
        path,
      }),
  };
}
