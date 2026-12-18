import { createHash, randomBytes } from "node:crypto";
import { canonicalize } from "../canonical.js";
import { base64urlDecodeString, base64urlEncodeString } from "../ids.js";

export type MockInvoiceFields = {
  v: 1;
  h: string;
  amt: number;
  exp: number;
  net: string;
  cur: string;
  desc: string;
};

const PREFIX = "lnmock1";

export function paymentHashOfPreimage(preimageHex: string): string {
  return createHash("sha256").update(Buffer.from(preimageHex, "hex")).digest("hex");
}

export function newPreimage(): { preimage: string; paymentHash: string } {
  const preimage = randomBytes(32).toString("hex");
  return { preimage, paymentHash: paymentHashOfPreimage(preimage) };
}

export function encodeMockInvoice(fields: MockInvoiceFields): string {
  const canonical = canonicalize(fields);
  if (!canonical) throw new Error("Invoice fields could not be canonicalized.");
  const checksum = createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  const packed = { ...fields, c: checksum };
  return PREFIX + base64urlEncodeString(JSON.stringify(packed));
}

export function decodeMockInvoice(invoice: string): MockInvoiceFields | null {
  if (!invoice.startsWith(PREFIX)) return null;
  try {
    const json = base64urlDecodeString(invoice.slice(PREFIX.length));
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    const fields: MockInvoiceFields = {
      v: 1,
      h: String(record.h ?? ""),
      amt: Number(record.amt),
      exp: Number(record.exp),
      net: String(record.net ?? ""),
      cur: String(record.cur ?? ""),
      desc: String(record.desc ?? ""),
    };
    if (record.v !== 1) return null;
    if (!/^[0-9a-f]{64}$/.test(fields.h)) return null;
    if (!Number.isInteger(fields.amt) || fields.amt < 0) return null;
    if (!Number.isInteger(fields.exp)) return null;
    if (!fields.net || !fields.cur) return null;
    const canonical = canonicalize(fields);
    if (!canonical) return null;
    const checksum = createHash("sha256").update(canonical).digest("hex").slice(0, 16);
    if (record.c !== checksum) return null;
    return fields;
  } catch {
    return null;
  }
}

export function looksLikeBolt11(invoice: string): boolean {
  return /^ln(bc|tb|tbs|bcrt)[0-9a-z]+$/i.test(invoice);
}
