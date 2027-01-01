import { decodeInvoice } from "./protocol/bolt11.js";
import { parseL402Header, wwwAuthenticateHeader, type HeaderMap } from "./protocol/parse.js";
import type { ChallengeFetcher, FetchedChallenge, ProbeRequest } from "./scan/fetch.js";
import { classifyFetchFailure, isPolicyBlock, type CheckFailureReason } from "./scan/failure.js";
import { assertPublicHttpUrl } from "./scan/ssrf.js";
import { couldNotCheckScan, inspectFetch } from "./scan/inspect.js";

export type DriftInput = {
  url: string;
  expected_amount?: string | number;
  expected_network?: string;
  expected_asset?: string;
  catalog_url?: string;
  method?: ProbeRequest["method"];
  json?: unknown;
};

export type DriftMismatch = {
  field: "amount" | "network" | "asset" | "live";
  declared: string | null;
  live: string | null;
  severity: "high" | "medium" | "low";
  message: string;
};

export type DriftReport = {
  report_type: "agent-tavern.drift.v1";
  price_msat: 0;
  charged: false;
  url: string;
  final_url: string;
  observed_at: string;
  http_status: number;
  protocols: Array<"L402" | "x402">;
  declared_source: "caller" | "catalog_url" | "well_known_x402" | "none";
  declared: {
    amount: string | null;
    network: string | null;
    asset: string | null;
    catalog_url: string | null;
    matched_entry: Record<string, unknown> | null;
  };
  live: {
    amount: string | null;
    network: string | null;
    asset: string | null;
    offers_count: number;
  };
  drift_detected: boolean;
  mismatches: DriftMismatch[];
  summary: string;
  operator_decides: true;
  disclaimer: string;
  method: "GET" | "HEAD" | "POST";
  payment_determination: "payment_requested" | "no_payment_requested" | "could_not_determine";
  payment_determination_reason: string;
  suggested_method: "POST" | null;
  check_status: "checked" | "could_not_check";
  failure_reason: CheckFailureReason | null;
};

type Offer = { amount: string | null; network: string | null; asset: string | null };

const DISCLAIMER =
  "This compares one live response with a declared price. It does not pay, it does not move bitcoin or USDC, and it is not a certification. The operator decides whether to pay.";

const NETWORK_ALIASES: Record<string, string> = {
  base: "eip155:8453",
  "eip155:8453": "eip155:8453",
  "base-sepolia": "eip155:84532",
  "eip155:84532": "eip155:84532",
  ethereum: "eip155:1",
  "eip155:1": "eip155:1",
};

export async function catalogDrift(fetcher: ChallengeFetcher, input: DriftInput, now: Date): Promise<DriftReport> {
  assertPublicHttpUrl(input.url);
  if (input.catalog_url) assertPublicHttpUrl(input.catalog_url);

  const liveOutcome = await fetchOrNull(fetcher, input.url, { method: input.method, json: input.json });
  const liveFetch = liveOutcome.fetched;
  const liveFailure = liveOutcome.failure;
  const scan = liveFetch
    ? inspectFetch(liveFetch, now.toISOString())
    : liveFailure
      ? couldNotCheckScan(input.url, input.method ?? "GET", liveFailure, now.toISOString())
      : null;
  const offers = liveFetch ? liveOffers(liveFetch) : [];
  const protocols = liveFetch ? liveProtocols(liveFetch) : [];
  const declared = await resolveDeclared(fetcher, input, liveFetch);

  const compared = bestOffer(offers, declared);
  const mismatches = compareTerms(declared, compared, liveFetch);
  const driftDetected = mismatches.some((item) => item.severity === "high" || item.severity === "medium");

  return {
    report_type: "agent-tavern.drift.v1",
    price_msat: 0,
    charged: false,
    url: input.url,
    final_url: liveFetch?.finalUrl ?? input.url,
    observed_at: now.toISOString(),
    http_status: liveFetch?.status ?? 0,
    protocols,
    declared_source: declared.source,
    declared: {
      amount: declared.amount,
      network: declared.network,
      asset: declared.asset,
      catalog_url: declared.catalog_url,
      matched_entry: declared.matched_entry,
    },
    live: {
      amount: compared?.amount ?? null,
      network: compared?.network ?? null,
      asset: compared?.asset ?? null,
      offers_count: offers.length,
    },
    drift_detected: driftDetected,
    mismatches,
    summary: summarize(driftDetected, mismatches, declared.source, liveFetch),
    operator_decides: true,
    disclaimer: DISCLAIMER,
    method: scan?.method ?? input.method ?? "GET",
    payment_determination: scan?.payment_determination ?? "could_not_determine",
    payment_determination_reason:
      scan?.payment_determination_reason ??
      `${input.method ?? "GET"} did not return a response, so this check could not determine whether the endpoint requests payment.`,
    suggested_method: scan?.suggested_method ?? ((input.method ?? "GET") === "POST" ? null : "POST"),
    check_status: liveFailure ? "could_not_check" : "checked",
    failure_reason: liveFailure,
  };
}

type ResolvedDeclared = {
  source: DriftReport["declared_source"];
  amount: string | null;
  network: string | null;
  asset: string | null;
  catalog_url: string | null;
  matched_entry: Record<string, unknown> | null;
  catalog_note: string | null;
};

async function resolveDeclared(
  fetcher: ChallengeFetcher,
  input: DriftInput,
  liveFetch: FetchedChallenge | null,
): Promise<ResolvedDeclared> {
  const caller = {
    amount: normalizeOptional(input.expected_amount),
    network: normalizeOptional(input.expected_network),
    asset: normalizeOptional(input.expected_asset),
  };
  const hasCaller = Boolean(caller.amount || caller.network || caller.asset);
  const catalogUrl = input.catalog_url
    ? input.catalog_url
    : hasCaller
      ? null
      : wellKnownUrl(liveFetch?.finalUrl ?? input.url);

  if (!catalogUrl) {
    return {
      source: hasCaller ? "caller" : "none",
      amount: caller.amount,
      network: caller.network,
      asset: caller.asset,
      catalog_url: null,
      matched_entry: null,
      catalog_note: null,
    };
  }

  const source = input.catalog_url ? "catalog_url" : "well_known_x402";
  const catalogOutcome = await fetchOrNull(fetcher, catalogUrl);
  const fetched = catalogOutcome.fetched;
  const parsed = fetched && fetched.status >= 200 && fetched.status < 300 ? parseJson(fetched.body) : null;
  const matched = parsed ? findDeclaredEntry(parsed, liveFetch?.finalUrl ?? input.url) : null;
  const fromCatalog = matched ? termsFromEntry(matched) : { amount: null, network: null, asset: null };
  const catalogNote =
    !fetched || fetched.status < 200 || fetched.status >= 300 || !parsed
      ? "The declared catalog was missing or was not JSON."
      : matched
        ? null
        : "The declared catalog had no entry for this URL.";

  return {
    source: parsed || input.catalog_url ? source : "none",
    amount: caller.amount ?? fromCatalog.amount,
    network: caller.network ?? fromCatalog.network,
    asset: caller.asset ?? fromCatalog.asset,
    catalog_url: catalogUrl,
    matched_entry: matched,
    catalog_note: catalogNote,
  };
}

function liveOffers(fetched: FetchedChallenge): Offer[] {
  const offers: Offer[] = [];
  const headers = fetched.headers as HeaderMap;
  for (const name of ["payment-required", "x-payment"]) {
    const raw = headerString(headers, name);
    if (!raw) continue;
    offers.push(...offersFromDocument(parsePaymentDocument(raw)));
  }
  const body = parseJson(fetched.body);
  if (body) offers.push(...offersFromDocument(body));
  const www = wwwAuthenticateHeader(headers);
  const l402 = www ? parseL402Header(www) : { params: null, issues: [] };
  if (l402.params?.invoice) {
    const decoded = decodeInvoice(l402.params.invoice);
    offers.push({
      amount: decoded.amount_msat !== null ? String(decoded.amount_msat) : null,
      network: decoded.network ?? "lightning",
      asset: decoded.currency ?? "BTC",
    });
  }
  return dedupe(offers);
}

function liveProtocols(fetched: FetchedChallenge): Array<"L402" | "x402"> {
  const protocols: Array<"L402" | "x402"> = [];
  const headers = fetched.headers as HeaderMap;
  const www = wwwAuthenticateHeader(headers);
  if (www && parseL402Header(www).params) protocols.push("L402");
  if (headerString(headers, "payment-required") || headerString(headers, "x-payment") || offersFromDocument(parseJson(fetched.body)).length > 0) {
    if (!protocols.includes("x402") && (headerString(headers, "payment-required") || headerString(headers, "x-payment") || bodyHasAccepts(parseJson(fetched.body)))) {
      protocols.push("x402");
    }
  }
  return protocols;
}

function bodyHasAccepts(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && Array.isArray((value as { accepts?: unknown }).accepts));
}

function offersFromDocument(value: unknown): Offer[] {
  if (!value) return [];
  if (Array.isArray(value)) return value.flatMap((item) => offersFromDocument(item));
  if (typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const offers: Offer[] = [];
  if (Array.isArray(record.accepts)) {
    for (const item of record.accepts) {
      const offer = offerFromRecord(item);
      if (offer) offers.push(offer);
    }
  }
  const self = offerFromRecord(record);
  if (self && (self.amount || self.network || self.asset) && !Array.isArray(record.accepts)) offers.push(self);
  return offers;
}

function offerFromRecord(value: unknown): Offer | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const amount = readAmount(record);
  const network = readString(record, "network");
  const asset = readString(record, "asset") ?? readString(record, "currency");
  if (!amount && !network && !asset) return null;
  return { amount, network, asset };
}

function findDeclaredEntry(root: unknown, targetUrl: string): Record<string, unknown> | null {
  const matches: Array<{ score: number; entry: Record<string, unknown> }> = [];
  walk(root, 0, (record) => {
    const entryUrl = readString(record, "url") ?? readString(record, "resource") ?? readString(record, "endpoint");
    if (entryUrl && urlsMatch(entryUrl, targetUrl)) {
      matches.push({ score: 2, entry: record });
      return;
    }
    if (!entryUrl && (Array.isArray(record.accepts) || readAmount(record))) {
      matches.push({ score: 1, entry: record });
    }
  });
  const exact = matches.filter((item) => item.score === 2);
  if (exact.length > 0) return exact[0]?.entry ?? null;
  const generic = matches.filter((item) => item.score === 1);
  if (generic.length === 1) return generic[0]?.entry ?? null;
  return null;
}

function termsFromEntry(entry: Record<string, unknown>): Offer {
  const direct = offerFromRecord(entry);
  if (direct && (direct.amount || direct.network || direct.asset)) return direct;
  if (Array.isArray(entry.accepts)) {
    const first = offerFromRecord(entry.accepts[0]);
    if (first) return first;
  }
  return { amount: null, network: null, asset: null };
}

function bestOffer(offers: Offer[], declared: ResolvedDeclared): Offer | null {
  if (offers.length === 0) return null;
  let best = offers[0] ?? null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const offer of offers) {
    const score = mismatchCount(declared, offer);
    if (score < bestScore) {
      best = offer;
      bestScore = score;
    }
  }
  return best;
}

function mismatchCount(declared: ResolvedDeclared, offer: Offer): number {
  let count = 0;
  if (declared.amount && (!offer.amount || !amountsEqual(declared.amount, offer.amount))) count += 1;
  if (declared.network && (!offer.network || !networksEqual(declared.network, offer.network))) count += 1;
  if (declared.asset && (!offer.asset || !assetsEqual(declared.asset, offer.asset))) count += 1;
  return count;
}

function compareTerms(
  declared: ResolvedDeclared,
  live: Offer | null,
  liveFetch: FetchedChallenge | null,
): DriftMismatch[] {
  const mismatches: DriftMismatch[] = [];
  if (!liveFetch) {
    mismatches.push({
      field: "live",
      declared: declared.amount,
      live: null,
      severity: "medium",
      message: "The live endpoint could not be fetched.",
    });
  } else if (!live || (!live.amount && !live.network && !live.asset)) {
    if (declared.amount || declared.network || declared.asset) {
      mismatches.push({
        field: "live",
        declared: declared.amount,
        live: null,
        severity: "medium",
        message: "The live response did not advertise payment terms to compare.",
      });
    }
  }
  if (declared.amount && live?.amount && !amountsEqual(declared.amount, live.amount)) {
    mismatches.push({
      field: "amount",
      declared: declared.amount,
      live: live.amount,
      severity: "high",
      message: `Live amount ${live.amount} does not match declared amount ${declared.amount}.`,
    });
  } else if (declared.amount && live && !live.amount) {
    mismatches.push({
      field: "amount",
      declared: declared.amount,
      live: null,
      severity: "medium",
      message: "The live response did not advertise an amount.",
    });
  }
  if (declared.network && live?.network && !networksEqual(declared.network, live.network)) {
    mismatches.push({
      field: "network",
      declared: declared.network,
      live: live.network,
      severity: "high",
      message: `Live network ${live.network} does not match declared network ${declared.network}.`,
    });
  } else if (declared.network && live && !live.network) {
    mismatches.push({
      field: "network",
      declared: declared.network,
      live: null,
      severity: "medium",
      message: "The live response did not advertise a network.",
    });
  }
  if (declared.asset && live?.asset && !assetsEqual(declared.asset, live.asset)) {
    mismatches.push({
      field: "asset",
      declared: declared.asset,
      live: live.asset,
      severity: "high",
      message: `Live asset ${live.asset} does not match declared asset ${declared.asset}.`,
    });
  } else if (declared.asset && live && !live.asset) {
    mismatches.push({
      field: "asset",
      declared: declared.asset,
      live: null,
      severity: "medium",
      message: "The live response did not advertise an asset.",
    });
  }
  if (declared.catalog_note) {
    mismatches.push({
      field: "live",
      declared: null,
      live: null,
      severity: "low",
      message: declared.catalog_note,
    });
  }
  return mismatches;
}

function summarize(
  driftDetected: boolean,
  mismatches: DriftMismatch[],
  source: DriftReport["declared_source"],
  liveFetch: FetchedChallenge | null,
): string {
  if (!liveFetch) return "The live endpoint could not be fetched, so the declared price could not be confirmed.";
  if (source === "none") return "No declared price was available to compare with the live response.";
  if (!driftDetected) return "The live payment terms match the declared amount, network, and asset.";
  const high = mismatches.filter((item) => item.severity === "high").map((item) => item.field);
  if (high.length > 0) return `Live payment terms drift from the declared ${high.join(", ")}.`;
  return mismatches[0]?.message ?? "The live response could not be matched to the declared terms.";
}

async function fetchOrNull(
  fetcher: ChallengeFetcher,
  url: string,
  probe?: ProbeRequest,
): Promise<{ fetched: FetchedChallenge | null; failure: CheckFailureReason | null }> {
  try {
    const fetched = await fetcher(url, probe);
    return { fetched: { ...fetched, method: fetched.method ?? probe?.method ?? "GET" }, failure: null };
  } catch (error) {
    if (isPolicyBlock(error)) throw error;
    return { fetched: null, failure: classifyFetchFailure(error) };
  }
}

function wellKnownUrl(base: string): string {
  return `${new URL(base).origin}/.well-known/x402`;
}

function parsePaymentDocument(raw: string): unknown {
  const trimmed = raw.trim();
  const direct = parseJson(trimmed);
  if (direct) return direct;
  try {
    return parseJson(Buffer.from(trimmed, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function parseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  }
}

function walk(value: unknown, depth: number, visit: (record: Record<string, unknown>) => void): void {
  if (depth > 8 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 200)) walk(item, depth + 1, visit);
    return;
  }
  const record = value as Record<string, unknown>;
  visit(record);
  for (const child of Object.values(record).slice(0, 200)) walk(child, depth + 1, visit);
}

function urlsMatch(entryUrl: string, targetUrl: string): boolean {
  try {
    const entry = new URL(entryUrl, targetUrl);
    const target = new URL(targetUrl);
    const path = (url: URL) => url.pathname.replace(/\/$/, "") || "/";
    return entry.origin === target.origin && path(entry) === path(target);
  } catch {
    return entryUrl.replace(/\/$/, "") === targetUrl.replace(/\/$/, "");
  }
}

function readAmount(record: Record<string, unknown>): string | null {
  for (const key of ["maxAmountRequired", "amount", "price", "max_amount_required"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function headerString(headers: HeaderMap, name: string): string | null {
  const raw = headers[name];
  if (typeof raw === "string" && raw.length > 0) return raw;
  if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0];
  return null;
}

function normalizeOptional(value: string | number | undefined): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function amountsEqual(left: string, right: string): boolean {
  return canonicalAmount(left) === canonicalAmount(right);
}

function canonicalAmount(value: string): string {
  const trimmed = value.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return trimmed.toLowerCase();
  if (!trimmed.includes(".")) return trimmed.replace(/^0+(?=\d)/, "") || "0";
  const [whole, fraction] = trimmed.split(".");
  const normalizedWhole = (whole ?? "0").replace(/^0+(?=\d)/, "") || "0";
  const normalizedFraction = (fraction ?? "").replace(/0+$/, "");
  return normalizedFraction ? `${normalizedWhole}.${normalizedFraction}` : normalizedWhole;
}

function networksEqual(left: string, right: string): boolean {
  return canonicalNetwork(left) === canonicalNetwork(right);
}

function canonicalNetwork(value: string): string {
  const key = value.trim().toLowerCase();
  return NETWORK_ALIASES[key] ?? key;
}

function assetsEqual(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function dedupe(offers: Offer[]): Offer[] {
  const seen = new Set<string>();
  const out: Offer[] = [];
  for (const offer of offers) {
    const key = `${offer.amount ?? ""}|${offer.network ?? ""}|${offer.asset ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(offer);
  }
  return out;
}
