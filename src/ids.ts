import { createHash, randomBytes } from "node:crypto";

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

export function sha256Hex(bytes: Uint8Array | string): string {
  const data = typeof bytes === "string" ? Buffer.from(bytes) : Buffer.from(bytes);
  return createHash("sha256").update(data).digest("hex");
}

export function randomHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

export function base64urlEncodeString(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

export function base64urlDecodeString(value: string): string {
  return Buffer.from(value, "base64url").toString("utf8");
}
