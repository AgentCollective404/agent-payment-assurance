import { createRequire } from "node:module";
import { decodeMockInvoice, looksLikeBolt11 } from "../payments/invoice.js";

type DecodedSection = { name: string; value?: unknown };

type DecodedBolt11 = {
  sections: DecodedSection[];
  expiry?: number;
};

const require = createRequire(import.meta.url);
const bolt11 = require("light-bolt11-decoder") as {
  decode: (invoice: string) => DecodedBolt11;
};

export type InvoiceDecode = {
  kind: "mock" | "bolt11" | "unrecognized";
  payment_hash: string | null;
  amount_msat: number | null;
  expires_at: string | null;
  network: string | null;
  currency: string | null;
  description: string | null;
  description_hash_reported: false;
  error: string | null;
};

export function decodeInvoice(invoice: string, now = new Date()): InvoiceDecode {
  const mock = decodeMockInvoice(invoice);
  if (mock) {
    return {
      kind: "mock",
      payment_hash: mock.h,
      amount_msat: mock.amt,
      expires_at: new Date(mock.exp * 1000).toISOString(),
      network: mock.net,
      currency: mock.cur,
      description: mock.desc,
      description_hash_reported: false,
      error: null,
    };
  }
  if (!looksLikeBolt11(invoice)) {
    return emptyDecode("unrecognized", "The invoice is neither a lab mock invoice nor a BOLT11 payment request.");
  }
  try {
    const decoded = bolt11.decode(invoice);
    const paymentHash = sectionString(decoded, "payment_hash");
    const amountRaw = sectionString(decoded, "amount");
    const description = sectionString(decoded, "description");
    const network = sectionString(decoded, "coin_network");
    const timestamp = sectionNumber(decoded, "timestamp");
    // light-bolt11-decoder's `expiry` field is the relative `x` tag in seconds, not a unix time.
    // BOLT11 omits `x` to mean 3600 seconds.
    const expirySeconds = sectionNumber(decoded, "expiry") ?? 3600;
    const expiresAt = timestamp === null ? null : new Date((timestamp + expirySeconds) * 1000).toISOString();
    return {
      kind: "bolt11",
      payment_hash: paymentHash,
      amount_msat: amountRaw !== null && /^\d+$/.test(amountRaw) ? Number(amountRaw) : null,
      expires_at: expiresAt,
      network,
      currency: currencyFromBolt11(invoice),
      description,
      description_hash_reported: false,
      error: null,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "decode failed";
    return emptyDecode("bolt11", `BOLT11 decode failed: ${detail}`);
  }

  function emptyDecode(kind: InvoiceDecode["kind"], error: string): InvoiceDecode {
    void now;
    return {
      kind,
      payment_hash: null,
      amount_msat: null,
      expires_at: null,
      network: null,
      currency: null,
      description: null,
      description_hash_reported: false,
      error,
    };
  }
}

function sectionString(decoded: DecodedBolt11, name: string): string | null {
  const section = decoded.sections.find((item) => item.name === name);
  if (!section || section.value === undefined || section.value === null) return null;
  if (typeof section.value === "string") return section.value;
  if (typeof section.value === "number") return String(section.value);
  if (typeof section.value === "object" && section.value && "bech32" in section.value) {
    const bech32 = (section.value as { bech32?: unknown }).bech32;
    return typeof bech32 === "string" ? bech32 : null;
  }
  return null;
}

function sectionNumber(decoded: DecodedBolt11, name: string): number | null {
  const section = decoded.sections.find((item) => item.name === name);
  return typeof section?.value === "number" ? section.value : null;
}

function currencyFromBolt11(invoice: string): string | null {
  const match = /^ln(bc|tb|tbs|bcrt)/i.exec(invoice);
  if (!match?.[1]) return null;
  return match[1].toLowerCase() === "bc" || match[1].toLowerCase() === "tb" || match[1].toLowerCase() === "bcrt" || match[1].toLowerCase() === "tbs"
    ? "BTC"
    : null;
}
