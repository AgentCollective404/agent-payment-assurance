export type HeaderMap = Record<string, string | string[] | undefined>;

export type L402Params = {
  version: string | null;
  macaroon: string | null;
  invoice: string | null;
};

export type X402AcceptView = {
  scheme: string | null;
  network: string | null;
  asset: string | null;
  amount: string | null;
  payTo: string | null;
  maxTimeoutSeconds: number | null;
  invoice: string | null;
};

export type ParseIssue = { code: string; detail: string };

export function headerValue(headers: HeaderMap, name: string): string | null {
  const values = headerValues(headers, name);
  return values[0] ?? null;
}

export function headerValues(headers: HeaderMap, name: string): string[] {
  const raw = headers[name.toLowerCase()] ?? headers[name];
  if (typeof raw === "string") return raw.length > 0 ? [raw] : [];
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && item.length > 0);
}

/** Join every WWW-Authenticate header, including repeated headers fetch exposes as an array. */
export function wwwAuthenticateHeader(headers: HeaderMap): string | null {
  const values = headerValues(headers, "www-authenticate");
  if (values.length === 0) return null;
  return values.join(", ");
}

export function parseWwwAuthenticate(header: string | null): { scheme: string; params: Record<string, string> } | null {
  const challenges = parseAuthChallenges(header);
  return challenges[0] ?? null;
}

export function parseAuthChallenges(header: string | null): Array<{ scheme: string; params: Record<string, string> }> {
  if (!header) return [];
  return splitAuthChallenges(header).flatMap((part) => {
    const parsed = parseOneChallenge(part);
    return parsed ? [parsed] : [];
  });
}

function parseOneChallenge(header: string): { scheme: string; params: Record<string, string> } | null {
  const trimmed = header.trim();
  const schemeMatch = /^([A-Za-z][A-Za-z0-9_-]*)\s*(.*)$/.exec(trimmed);
  if (!schemeMatch?.[1]) return null;
  const params: Record<string, string> = {};
  const rest = schemeMatch[2] ?? "";
  const re = /([A-Za-z][A-Za-z0-9_-]*)\s*=\s*("([^"]*)"|([^,\s]+))/g;
  for (const match of rest.matchAll(re)) {
    const key = match[1];
    if (!key) continue;
    params[key.toLowerCase()] = match[3] ?? match[4] ?? "";
  }
  return { scheme: schemeMatch[1], params };
}

/** A comma starts a new challenge when the next token is a scheme, not `name=`. */
export function splitAuthChallenges(header: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i] ?? "";
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === "," && !inQuotes) {
      const rest = header.slice(i + 1).trimStart();
      const schemeThenSpace = /^[A-Za-z][A-Za-z0-9_-]*\s+/.test(rest);
      const looksLikeParam = /^[A-Za-z][A-Za-z0-9_-]*\s*=/.test(rest);
      if (schemeThenSpace && !looksLikeParam) {
        if (current.trim()) parts.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function parseL402Header(header: string | null): { params: L402Params | null; issues: ParseIssue[] } {
  const issues: ParseIssue[] = [];
  if (!header) {
    issues.push({ code: "l402_header_missing", detail: "WWW-Authenticate is absent." });
    return { params: null, issues };
  }
  const parsed = parseAuthChallenges(header).find((challenge) => challenge.scheme.toLowerCase() === "l402");
  if (!parsed) {
    issues.push({ code: "l402_scheme_missing", detail: "WWW-Authenticate does not use the L402 scheme." });
    return { params: null, issues };
  }
  const macaroon = parsed.params.macaroon || parsed.params.token || null;
  const invoice = parsed.params.invoice || null;
  if (!macaroon) issues.push({ code: "l402_macaroon_missing", detail: "L402 macaroon or token parameter is empty." });
  if (!invoice) issues.push({ code: "l402_invoice_missing", detail: "L402 invoice parameter is empty." });
  return {
    params: {
      version: parsed.params.version ?? null,
      macaroon,
      invoice,
    },
    issues,
  };
}

export function parsePaymentRequiredHeader(header: string | null): { accept: X402AcceptView | null; issues: ParseIssue[] } {
  const issues: ParseIssue[] = [];
  if (!header) {
    return { accept: null, issues };
  }
  let json: string;
  try {
    json = Buffer.from(header, "base64").toString("utf8");
    if (!json.trim().startsWith("{")) {
      throw new Error("not json");
    }
  } catch {
    issues.push({ code: "x402_header_undecodable", detail: "PAYMENT-REQUIRED is not base64 JSON." });
    return { accept: null, issues };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    issues.push({ code: "x402_json_invalid", detail: "PAYMENT-REQUIRED JSON did not parse." });
    return { accept: null, issues };
  }
  if (!parsed || typeof parsed !== "object") {
    issues.push({ code: "x402_json_invalid", detail: "PAYMENT-REQUIRED JSON was not an object." });
    return { accept: null, issues };
  }
  const accepts = (parsed as { accepts?: unknown }).accepts;
  if (!Array.isArray(accepts) || accepts.length === 0) {
    issues.push({ code: "x402_accepts_missing", detail: "PAYMENT-REQUIRED has no accepts array." });
    return { accept: null, issues };
  }
  const views = accepts.map(readAccept).filter((entry): entry is X402AcceptView => entry !== null);
  if (views.length === 0) {
    issues.push({ code: "x402_accept_invalid", detail: "The first x402 accept entry is not an object." });
    return { accept: null, issues };
  }
  for (const accept of views) {
    if (!accept.scheme) issues.push({ code: "x402_scheme_missing", detail: "x402 accept entry has no scheme." });
    if (!accept.network) issues.push({ code: "x402_network_missing", detail: "x402 accept entry has no network." });
    if (!accept.amount) issues.push({ code: "x402_amount_missing", detail: "x402 accept entry has no amount." });
    if (isLightningX402(accept) && !accept.invoice) {
      issues.push({
        code: "x402_invoice_missing",
        detail: "The Lightning x402 accept entry has no extra.invoice.",
      });
    }
  }
  return { accept: views[0] ?? null, issues };
}

export function isLightningX402(accept: Pick<X402AcceptView, "network" | "asset">): boolean {
  const network = (accept.network ?? "").toLowerCase();
  const asset = (accept.asset ?? "").toLowerCase();
  if (network.startsWith("eip155:") || network.startsWith("solana:") || network.includes("evm")) return false;
  if (asset === "usdc" || asset === "usd" || asset === "usdt" || asset === "dai") return false;
  if (
    network.includes("lightning") ||
    network === "btc" ||
    network === "bitcoin" ||
    network === "mainnet" ||
    network === "testnet" ||
    network === "signet" ||
    network === "regtest" ||
    network === "bcrt"
  ) {
    return true;
  }
  return asset === "btc" || asset === "sat" || asset === "sats" || asset === "msat" || asset === "millisatoshi" || asset === "millisatoshis";
}

/** x402 Lightning amounts are millisatoshis, except an asset named sat or sats. */
export function lightningX402AmountMsat(accept: Pick<X402AcceptView, "network" | "asset" | "amount">): number | null {
  if (!isLightningX402(accept) || !accept.amount || !/^\d+$/.test(accept.amount)) return null;
  const asset = (accept.asset ?? "").toLowerCase();
  const amount = Number(accept.amount);
  if (asset === "sat" || asset === "sats") return amount * 1000;
  return amount;
}

function readAccept(value: unknown): X402AcceptView | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const extra = record.extra && typeof record.extra === "object" ? (record.extra as Record<string, unknown>) : {};
  return {
    scheme: typeof record.scheme === "string" ? record.scheme : null,
    network: typeof record.network === "string" ? record.network : null,
    asset: typeof record.asset === "string" ? record.asset : null,
    amount: typeof record.amount === "string" || typeof record.amount === "number" ? String(record.amount) : null,
    payTo: typeof record.payTo === "string" ? record.payTo : null,
    maxTimeoutSeconds: typeof record.maxTimeoutSeconds === "number" ? record.maxTimeoutSeconds : null,
    invoice: typeof extra.invoice === "string" ? extra.invoice : null,
  };
}
