import { decodeInvoice, type InvoiceDecode } from "../protocol/bolt11.js";
import {
  headerValue,
  lightningX402AmountMsat,
  parseL402Header,
  parsePaymentRequiredHeader,
  wwwAuthenticateHeader,
  type HeaderMap,
  type ParseIssue,
} from "../protocol/parse.js";
import type { FetchedChallenge, ProbeMethod } from "./fetch.js";
import { failureDetail, type CheckFailureReason } from "./failure.js";

export type ScanReport = {
  report_type: "agent-tavern.scan.v1";
  url: string;
  final_url: string;
  fetched_at: string;
  http_status: number;
  latency_ms: number;
  well_formed: boolean;
  protocols: Array<"L402" | "x402">;
  issues: ParseIssue[];
  observations: {
    l402: { version: string | null; has_macaroon: boolean; has_invoice: boolean; invoice_kind: string | null } | null;
    x402: { scheme: string | null; network: string | null; amount: string | null; has_invoice: boolean } | null;
    body_truncated: boolean;
  };
  paid: false;
  simulated_payment: false;
  disclaimer: string;
  method: "GET" | "HEAD" | "POST";
  payment_determination: "payment_requested" | "no_payment_requested" | "could_not_determine";
  payment_determination_reason: string;
  suggested_method: "POST" | null;
  check_status: "checked" | "could_not_check";
  failure_reason: CheckFailureReason | null;
};

const DISCLAIMER =
  "Well-formed describes this HTTP response only. It does not mean a payment would settle, that delivery would succeed, or that the operator is trustworthy.";

const STRUCTURAL = new Set([
  "l402_scheme_missing",
  "l402_macaroon_missing",
  "l402_invoice_missing",
  "x402_header_undecodable",
  "x402_json_invalid",
  "x402_accepts_missing",
  "x402_accept_invalid",
  "x402_scheme_missing",
  "x402_network_missing",
  "x402_amount_missing",
  "x402_invoice_missing",
  "invoice_unrecognized",
  "invoice_mismatch",
  "status_not_402",
  "challenge_missing",
]);

export function inspectFetch(fetched: FetchedChallenge, fetchedAt: string): ScanReport {
  const headers = fetched.headers as HeaderMap;
  const www = wwwAuthenticateHeader(headers);
  const paymentRequired = headerValue(headers, "payment-required");
  const l402 = www ? parseL402Header(www) : { params: null, issues: [] as ParseIssue[] };
  const x402 = paymentRequired ? parsePaymentRequiredHeader(paymentRequired) : { accept: null, issues: [] as ParseIssue[] };
  const issues: ParseIssue[] = [...l402.issues, ...x402.issues];
  const protocols: Array<"L402" | "x402"> = [];
  if (l402.params && l402.issues.length === 0) protocols.push("L402");
  if (x402.accept && x402.issues.length === 0) protocols.push("x402");

  if (fetched.status !== 402) {
    issues.push({
      code: "status_not_402",
      detail: `The response status was ${fetched.status}, not 402.`,
    });
  } else if (protocols.length === 0 && issues.length === 0) {
    issues.push({
      code: "challenge_missing",
      detail: "The response was HTTP 402 and carried neither an L402 header nor a PAYMENT-REQUIRED header.",
    });
  }

  const invoice = l402.params?.invoice ?? x402.accept?.invoice ?? null;
  let invoiceKind: string | null = null;
  if (invoice) {
    const decoded = decodeInvoice(invoice);
    invoiceKind = decoded.kind;
    const sameRail = x402.accept ? lightningX402AmountMsat(x402.accept) : null;
    issues.push(
      ...invoiceIssues(decoded, sameRail, sameRail === null ? null : (x402.accept?.network ?? null)),
    );
  }
  if (l402.params?.invoice && x402.accept?.invoice && l402.params.invoice !== x402.accept.invoice) {
    issues.push({
      code: "invoice_mismatch",
      detail: "The L402 invoice and the x402 extra.invoice are different strings.",
    });
  }

  const structural = issues.some((issue) => STRUCTURAL.has(issue.code));
  const determination = paymentDetermination(fetched, scanWellFormed(fetched, protocols, structural));
  if (determination.payment_determination === "could_not_determine") {
    issues.push({ code: "could_not_determine", detail: determination.payment_determination_reason });
  }
  return {
    report_type: "agent-tavern.scan.v1",
    url: fetched.url,
    final_url: fetched.finalUrl,
    fetched_at: fetchedAt,
    http_status: fetched.status,
    latency_ms: fetched.latencyMs,
    well_formed: fetched.status === 402 && protocols.length > 0 && !structural,
    protocols,
    issues,
    observations: {
      l402: l402.params
        ? {
            version: l402.params.version,
            has_macaroon: Boolean(l402.params.macaroon),
            has_invoice: Boolean(l402.params.invoice),
            invoice_kind: invoiceKind,
          }
        : null,
      x402: x402.accept
        ? {
            scheme: x402.accept.scheme,
            network: x402.accept.network,
            amount: x402.accept.amount,
            has_invoice: Boolean(x402.accept.invoice),
          }
        : null,
      body_truncated: fetched.truncated,
    },
    paid: false,
    simulated_payment: false,
    disclaimer: DISCLAIMER,
    method: determination.method,
    payment_determination: determination.payment_determination,
    payment_determination_reason: determination.payment_determination_reason,
    suggested_method: determination.suggested_method,
    check_status: "checked",
    failure_reason: null,
  };
}

export function couldNotCheckScan(
  url: string,
  method: ProbeMethod,
  reason: CheckFailureReason,
  fetchedAt: string,
): ScanReport {
  const detail = failureDetail(reason);
  const determination = `${method} could not check this site (${reason}). ${detail}`;
  return {
    report_type: "agent-tavern.scan.v1",
    url,
    final_url: url,
    fetched_at: fetchedAt,
    http_status: 0,
    latency_ms: 0,
    well_formed: false,
    protocols: [],
    issues: [
      { code: "could_not_check", detail },
      { code: "could_not_determine", detail: determination },
    ],
    observations: { l402: null, x402: null, body_truncated: false },
    paid: false,
    simulated_payment: false,
    disclaimer: DISCLAIMER,
    method,
    payment_determination: "could_not_determine",
    payment_determination_reason: determination,
    suggested_method: null,
    check_status: "could_not_check",
    failure_reason: reason,
  };
}

function scanWellFormed(fetched: FetchedChallenge, protocols: Array<"L402" | "x402">, structural: boolean): boolean {
  return fetched.status === 402 && protocols.length > 0 && !structural;
}

function paymentDetermination(
  fetched: FetchedChallenge,
  wellFormed: boolean,
): {
  method: "GET" | "HEAD" | "POST";
  payment_determination: ScanReport["payment_determination"];
  payment_determination_reason: string;
  suggested_method: "POST" | null;
} {
  const method = fetched.method ?? "GET";
  if (wellFormed || (fetched.status === 402 && (fetched.headers["payment-required"] || fetched.headers["www-authenticate"]))) {
    return {
      method,
      payment_determination: "payment_requested",
      payment_determination_reason: `${method} returned a payment request.`,
      suggested_method: null,
    };
  }
  const ambiguous =
    fetched.status === 0 ||
    fetched.status === 400 ||
    fetched.status === 401 ||
    fetched.status === 403 ||
    fetched.status === 404 ||
    fetched.status === 405 ||
    fetched.status >= 500 ||
    (fetched.status >= 300 && fetched.status < 400);
  if (ambiguous) {
    const allow = fetched.headers.allow ?? "";
    const suggestPost = method !== "POST" && (fetched.status === 404 || fetched.status === 405) && (allow === "" || /\bPOST\b/i.test(allow));
    const allowNote = fetched.status === 405 && allow ? ` Allow: ${allow}.` : "";
    const suggestNote = suggestPost
      ? " A POST to the same URL may return a payment request. This check did not send POST."
      : "";
    const statusText = fetched.status === 0 ? "did not return a response" : `returned ${fetched.status}`;
    return {
      method,
      payment_determination: "could_not_determine",
      payment_determination_reason: `${method} ${statusText}, so this check could not determine whether the endpoint requests payment.${allowNote}${suggestNote}`,
      suggested_method: suggestPost ? "POST" : null,
    };
  }
  return {
    method,
    payment_determination: "no_payment_requested",
    payment_determination_reason: `${method} returned ${fetched.status} and did not request payment. This applies only to the ${method} request that was tested.`,
    suggested_method: null,
  };
}

function invoiceIssues(decoded: InvoiceDecode, x402AmountMsat: number | null, x402Network: string | null): ParseIssue[] {
  const issues: ParseIssue[] = [];
  if (decoded.kind === "unrecognized" || decoded.error) {
    issues.push({
      code: "invoice_unrecognized",
      detail: decoded.error ?? "The invoice could not be decoded.",
    });
    return issues;
  }
  if (decoded.expires_at && new Date(decoded.expires_at).getTime() <= Date.now()) {
    issues.push({ code: "invoice_expired", detail: "The decoded invoice expiry is already in the past." });
  }
  if (x402AmountMsat !== null && decoded.amount_msat !== null && decoded.amount_msat !== x402AmountMsat) {
    issues.push({
      code: "amount_mismatch",
      detail: "The decoded Lightning invoice amount and the Lightning x402 amount differ.",
    });
  }
  if (x402Network && decoded.network && x402Network !== decoded.network && decoded.kind === "mock") {
    issues.push({
      code: "network_mismatch",
      detail: "The decoded mock invoice network and the x402 network differ.",
    });
  }
  return issues;
}

export function advertisedPriceMsat(fetched: FetchedChallenge): number | null {
  const header = fetched.headers["x-price-msat"];
  if (header && /^\d+$/.test(header)) return Number(header);
  try {
    const parsed: unknown = JSON.parse(fetched.body);
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      const l402 = record.l402 && typeof record.l402 === "object" ? (record.l402 as Record<string, unknown>) : null;
      const candidates = [record.price_msat, record.amount_msat, l402?.amount_msat];
      for (const candidate of candidates) {
        if (typeof candidate === "number" && Number.isInteger(candidate) && candidate >= 0) return candidate;
        if (typeof candidate === "string" && /^\d+$/.test(candidate)) return Number(candidate);
      }
    }
  } catch {
    return null;
  }
  return null;
}

export type Risk = { code: string; detail: string };

export function vettingRisks(fetched: FetchedChallenge, scan: ScanReport): Risk[] {
  const risks: Risk[] = [];
  if (fetched.status === 0) {
    risks.push({ code: "endpoint_unreachable", detail: "The URL did not return a response." });
  }
  if (!scan.well_formed) {
    const code =
      scan.payment_determination === "could_not_determine"
        ? "could_not_determine"
        : scan.http_status === 402
          ? "malformed_challenge"
          : "no_payment_challenge";
    risks.push({
      code,
      detail: scan.payment_determination_reason || scan.issues.map((issue) => issue.detail).join(" ") || "The response did not contain a well-formed 402 challenge.",
    });
  }
  if (scan.issues.some((issue) => issue.code === "invoice_expired")) {
    risks.push({ code: "invoice_expired", detail: "The invoice expiry is already in the past." });
  }
  if (scan.issues.some((issue) => issue.code === "amount_mismatch" || issue.code === "invoice_mismatch")) {
    risks.push({ code: "invoice_amount_mismatch", detail: "Stated amounts or invoice strings in the challenge do not match." });
  }
  const advertised = advertisedPriceMsat(fetched);
  const invoice = scan.observations.l402?.has_invoice ? headerInvoiceAmount(fetched) : null;
  if (advertised !== null && invoice !== null && advertised !== invoice) {
    risks.push({
      code: "advertised_price_mismatch",
      detail: `A stated price of ${advertised} msat differs from the decoded invoice amount of ${invoice} msat.`,
    });
  }
  if (!fetched.finalUrl.startsWith("https:")) {
    risks.push({ code: "tls_absent", detail: "The final URL did not use HTTPS." });
  } else if (fetched.tls.certificate_valid === false) {
    risks.push({ code: "tls_certificate_expired", detail: "The certificate dates do not cover the current time." });
  }
  return dedupe(risks);
}

function headerInvoiceAmount(fetched: FetchedChallenge): number | null {
  const header = wwwAuthenticateHeader(fetched.headers as HeaderMap);
  if (!header) return null;
  const parsed = parseL402Header(header);
  if (!parsed.params?.invoice) return null;
  return decodeInvoice(parsed.params.invoice).amount_msat;
}

function dedupe(risks: Risk[]): Risk[] {
  const seen = new Set<string>();
  return risks.filter((risk) => {
    if (seen.has(risk.code)) return false;
    seen.add(risk.code);
    return true;
  });
}
