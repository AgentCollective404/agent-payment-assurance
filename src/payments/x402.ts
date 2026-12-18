export type X402Accept = {
  scheme: "exact";
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: {
    invoice: string;
    paymentFlow: "upfront";
  };
};

export const MOCK_PAY_TO = `02${"11".repeat(32)}`;

export function buildPaymentRequired(accept: X402Accept): string {
  const body = {
    x402Version: 2,
    accepts: [accept],
    note: "Subset used by this lab. Amount is millisatoshis as a decimal string. Settlement in this build is mock.",
  };
  return Buffer.from(JSON.stringify(body), "utf8").toString("base64");
}

export function l402Header(macaroon: string, invoice: string): string {
  return `L402 version="0", macaroon="${macaroon}", token="${macaroon}", invoice="${invoice}"`;
}

export type PresentedCredential = {
  macaroon: string;
  preimage: string;
};

export function parseAuthorizationHeader(value: string | undefined): PresentedCredential | null {
  if (!value) return null;
  const match = /^L402\s+(\S+)$/i.exec(value.trim());
  if (!match?.[1]) return null;
  return splitCredential(match[1]);
}

export function parsePaymentSignatureHeader(value: string | undefined): PresentedCredential | null {
  if (!value) return null;
  try {
    const json = Buffer.from(value, "base64").toString("utf8");
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.preimage !== "string" || typeof record.token !== "string") return null;
    if (!/^[0-9a-fA-F]{64}$/.test(record.preimage)) return null;
    return { macaroon: record.token, preimage: record.preimage.toLowerCase() };
  } catch {
    return null;
  }
}

export function encodePaymentSignature(credential: PresentedCredential): string {
  const body = {
    scheme: "exact",
    network: "mock:lightning",
    token: credential.macaroon,
    preimage: credential.preimage,
  };
  return Buffer.from(JSON.stringify(body), "utf8").toString("base64");
}

function splitCredential(token: string): PresentedCredential | null {
  const split = token.lastIndexOf(":");
  if (split <= 0) return null;
  const macaroon = token.slice(0, split);
  const preimage = token.slice(split + 1);
  if (!/^[0-9a-fA-F]{64}$/.test(preimage)) return null;
  if (!macaroon.includes(".")) return null;
  return { macaroon, preimage: preimage.toLowerCase() };
}
