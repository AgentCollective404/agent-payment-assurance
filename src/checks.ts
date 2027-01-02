import { decodeInvoice } from "./protocol/bolt11.js";
import { parseL402Header, parsePaymentRequiredHeader } from "./protocol/parse.js";
import { signDocument, type SignedDocument } from "./reports/signing.js";
import type { ChallengeFetcher, FetchedChallenge, ProbeRequest } from "./scan/fetch.js";
import { classifyFetchFailure, isPolicyBlock, type CheckFailureReason } from "./scan/failure.js";
import { couldNotCheckScan, inspectFetch, vettingRisks, type ScanReport } from "./scan/inspect.js";
import { assertPublicHttpUrl } from "./scan/ssrf.js";

export async function quickScan(fetcher: ChallengeFetcher, url: string, now: Date, probe?: ProbeRequest): Promise<ScanReport> {
  assertPublicHttpUrl(url);
  try {
    const fetched = await fetcher(url, probe);
    return inspectFetch({ ...fetched, method: fetched.method ?? probe?.method ?? "GET" }, now.toISOString());
  } catch (error) {
    if (isPolicyBlock(error)) throw error;
    return couldNotCheckScan(url, probe?.method ?? "GET", classifyFetchFailure(error), now.toISOString());
  }
}

export async function diagnosticsReport(
  fetcher: ChallengeFetcher,
  url: string,
  payment: { paymentHash: string; amountMsat: number; simulated?: boolean },
  privateKey: Uint8Array,
  now: Date,
): Promise<SignedDocument> {
  const outcome = await fetchOrExplain(fetcher, url);
  const fetched = outcome.fetched;
  const scan = outcome.failure
    ? couldNotCheckScan(url, "GET", outcome.failure, now.toISOString())
    : inspectFetch(fetched, now.toISOString());
  const invoices = invoiceDecodes(fetched);
  return signDocument(
    {
      report_type: "agent-tavern.diagnostics.v1",
      simulated_payment: payment.simulated !== false,
      real_funds: payment.simulated === false,
      price_msat: payment.amountMsat,
      payment_hash: payment.paymentHash,
      fetched_at: now.toISOString(),
      scan,
      invoices,
      tls: fetched.tls,
      compatibility: [
        "An L402 challenge on this reading uses a WWW-Authenticate scheme of L402 with macaroon or token, plus invoice.",
        "A PAYMENT-REQUIRED value is base64 JSON. This lab's own challenges use x402Version 2 and put the amount in millisatoshis as a decimal string.",
        "BOLT11 fields reported here are payment hash, amount, expiry, description, and the human-readable prefix when the decoder returns them. This decoder does not report a description hash.",
        "Invoices with the lnmock1 prefix are lab fixtures. They are not BOLT11 and must not be sent to a Lightning wallet.",
      ],
      disclaimer:
        "This is a reading of one HTTP response. It does not say the operator is trustworthy, and it does not say a later payment would be delivered.",
    },
    privateKey,
  );
}

export async function preflightReport(
  fetcher: ChallengeFetcher,
  url: string,
  now: Date,
  probe?: ProbeRequest,
): Promise<Record<string, unknown>> {
  const outcome = await fetchOrExplain(fetcher, url, probe);
  if (outcome.failure) {
    const scan = couldNotCheckScan(url, probe?.method ?? "GET", outcome.failure, now.toISOString());
    return {
      report_type: "agent-tavern.preflight.v1",
      price_msat: 0,
      charged: false,
      url,
      final_url: url,
      observed_at: now.toISOString(),
      http_status: 0,
      tls: { used: url.startsWith("https:"), certificate_valid: null, valid_to: null, valid_from: null, error: scan.payment_determination_reason },
      well_formed: false,
      protocols: [],
      issues: scan.issues,
      risks: [{ code: "could_not_check", detail: scan.issues[0]?.detail ?? "The site could not be checked." }],
      method: scan.method,
      payment_determination: scan.payment_determination,
      payment_determination_reason: scan.payment_determination_reason,
      suggested_method: null,
      check_status: scan.check_status,
      failure_reason: scan.failure_reason,
      operator_decides: true,
      disclaimer:
        "Free preflight of one response. It does not say the operator is trustworthy, solvent, or that a payment would be delivered. The operator keeps the payment decision.",
    };
  }
  const fetched = outcome.fetched;
  const scan = inspectFetch(fetched, now.toISOString());
  return {
    report_type: "agent-tavern.preflight.v1",
    price_msat: 0,
    charged: false,
    url: fetched.url,
    final_url: fetched.finalUrl,
    observed_at: now.toISOString(),
    http_status: fetched.status,
    tls: fetched.tls,
    well_formed: scan.well_formed,
    protocols: scan.protocols,
    issues: scan.issues,
    risks: vettingRisks(fetched, scan),
    method: scan.method,
    payment_determination: scan.payment_determination,
    payment_determination_reason: scan.payment_determination_reason,
    suggested_method: scan.suggested_method,
    check_status: scan.check_status,
    failure_reason: scan.failure_reason,
    operator_decides: true,
    disclaimer:
      "Free preflight of one response. It does not say the operator is trustworthy, solvent, or that a payment would be delivered. The operator keeps the payment decision.",
  };
}

const REMEDIATION: Record<string, string> = {
  invoice_expired: "The invoice expiry is already in the past. A later challenge would be a different request.",
  invoice_unrecognized: "The invoice string was not a lab mock invoice or a decoded BOLT11 invoice.",
  amount_mismatch: "The amounts in the challenge do not match each other.",
  invoice_mismatch: "The L402 invoice and the x402 invoice are different strings.",
  tls_absent: "The final URL did not use HTTPS.",
  tls_certificate_expired: "The certificate dates do not cover the current time.",
  malformed_challenge: "The 402 challenge is missing required fields.",
  no_payment_challenge: "The tested method did not request payment.",
  could_not_determine: "The tested method did not settle whether payment is requested.",
  endpoint_unreachable: "The URL did not return a response.",
  advertised_price_mismatch: "A stated price and the decoded invoice amount differ.",
};

export async function advancedVerificationReport(
  fetcher: ChallengeFetcher,
  url: string,
  payment: { paymentHash: string; amountMsat: number; simulated: boolean },
  priorObservations: number,
  privateKey: Uint8Array,
  now: Date,
): Promise<SignedDocument> {
  const outcome = await fetchOrExplain(fetcher, url);
  const fetched = outcome.fetched;
  const scan = outcome.failure
    ? couldNotCheckScan(url, "GET", outcome.failure, now.toISOString())
    : inspectFetch(fetched, now.toISOString());
  const risks = outcome.failure
    ? [{ code: "could_not_check", detail: scan.issues[0]?.detail ?? "The site could not be checked." }]
    : vettingRisks(fetched, scan);
  const invoices = invoiceDecodes(fetched);
  return signDocument(
    {
      report_type: "agent-tavern.verification.v1",
      simulated_payment: payment.simulated,
      real_funds: !payment.simulated,
      price_msat: payment.amountMsat,
      payment_hash: payment.paymentHash,
      url: fetched.url,
      final_url: fetched.finalUrl,
      observed_at: now.toISOString(),
      http_status: fetched.status,
      tls: fetched.tls,
      well_formed: scan.well_formed,
      protocols: scan.protocols,
      issues: scan.issues,
      risks,
      invoices,
      historical_observations: priorObservations,
      historical_note:
        priorObservations === 0
          ? "No earlier observations of this request are stored in this process."
          : `${priorObservations} earlier stored observations matched this request hash. That is not a reliability rating.`,
      remediation: risks.map((risk) => ({
        code: risk.code,
        detail: REMEDIATION[risk.code] ?? "The observation is listed in risks.",
      })),
      evidence_limitations: [
        "One HTTP response, plus invoices decoded from that response.",
        "No payment was sent to the URL by this check.",
        "Historical counts are this process only.",
        "This report does not say the operator is trustworthy or that a later payment would be delivered.",
      ],
      operator_decides: true,
      disclaimer:
        "Advanced verification of observable request properties. It is not a certification and it does not decide whether to pay.",
    },
    privateKey,
  );
}

export async function vettingReport(
  fetcher: ChallengeFetcher,
  url: string,
  payment: { paymentHash: string; amountMsat: number },
  privateKey: Uint8Array,
  now: Date,
): Promise<SignedDocument> {
  const outcome = await fetchOrExplain(fetcher, url);
  const fetched = outcome.fetched;
  const scan = outcome.failure
    ? couldNotCheckScan(url, "GET", outcome.failure, now.toISOString())
    : inspectFetch(fetched, now.toISOString());
  return signDocument(
    {
      report_type: "agent-tavern.vetting.v1",
      simulated_payment: true,
      real_funds: false,
      price_msat: payment.amountMsat,
      payment_hash: payment.paymentHash,
      url: fetched.url,
      final_url: fetched.finalUrl,
      observed_at: now.toISOString(),
      http_status: fetched.status,
      tls: fetched.tls,
      well_formed: scan.well_formed,
      risks: vettingRisks(fetched, scan),
      disclaimer:
        "Observable properties of one response. This does not say the operator is trustworthy, solvent, or that a payment would be delivered.",
    },
    privateKey,
  );
}

async function fetchOrExplain(
  fetcher: ChallengeFetcher,
  url: string,
  probe?: ProbeRequest,
): Promise<{ fetched: FetchedChallenge; failure: null } | { fetched: FetchedChallenge; failure: CheckFailureReason }> {
  try {
    const fetched = await fetcher(url, probe);
    return { fetched: { ...fetched, method: fetched.method ?? probe?.method ?? "GET" }, failure: null };
  } catch (error) {
    if (isPolicyBlock(error)) throw error;
    const reason = classifyFetchFailure(error);
    return {
      failure: reason,
      fetched: {
        url,
        finalUrl: url,
        status: 0,
        headers: {},
        body: "",
        truncated: false,
        latencyMs: 0,
        tls: { used: false, certificate_valid: null, valid_to: null, valid_from: null, error: reason },
        method: probe?.method ?? "GET",
      },
    };
  }
}

function invoiceDecodes(fetched: FetchedChallenge): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const l402 = parseL402Header(fetched.headers["www-authenticate"] ?? null);
  const x402 = parsePaymentRequiredHeader(fetched.headers["payment-required"] ?? null);
  if (l402.params?.invoice) out.push({ source: "l402", ...decodeInvoice(l402.params.invoice) });
  if (x402.accept?.invoice && x402.accept.invoice !== l402.params?.invoice) {
    out.push({ source: "x402", ...decodeInvoice(x402.accept.invoice) });
  }
  return out;
}
