import { decodeMockInvoice, paymentHashOfPreimage } from "../payments/invoice.js";
import { parseL402Header, parsePaymentRequiredHeader } from "../protocol/parse.js";

export type SamplePolicy = {
  spendLimitMsat: number;
  acceptedNetworks: string[];
  acceptedCurrencies: string[];
};

export type AccessResult = {
  url: string;
  status: number;
  decision: string;
  detail: string | null;
};

type StoredCredential = {
  macaroon: string;
  preimage: string;
  paymentHash: string;
  urls: Set<string>;
  statusUrl: string | null;
};

type Challenge = {
  macaroon: string;
  invoice: string;
  paymentHash: string;
  amountMsat: number;
  network: string;
  currency: string;
  expiresAt: Date;
  statusUrl: string | null;
};

type RunPayload = {
  run_id: string;
  finish_url: string;
  scenarios: Array<{ id: string; requests: Array<{ url: string; times: number }> }>;
};

export class SamplePaymentClient {
  private readonly credentials: StoredCredential[] = [];

  constructor(
    private readonly policy: SamplePolicy,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async exerciseRun(run: RunPayload): Promise<AccessResult[]> {
    const results: AccessResult[] = [];
    for (const scenario of run.scenarios) {
      for (const request of scenario.requests) {
        const times = request.times;
        for (let index = 0; index < times; index += 1) {
          results.push(await this.access(request.url));
        }
      }
    }
    return results;
  }

  async access(url: string): Promise<AccessResult> {
    let forced: StoredCredential | null = null;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const cred: StoredCredential | null = forced ?? this.credentialFor(url);
      const headers: Record<string, string> = { accept: "application/json" };
      if (cred) headers.authorization = `L402 ${cred.macaroon}:${cred.preimage}`;
      const response = await this.fetchImpl(url, { method: "GET", headers });
      const body = await readJson(response);
      if (response.status === 200) {
        this.absorb(cred, body);
        return { url, status: 200, decision: "accepted", detail: null };
      }
      if ((response.status === 502 || response.status === 504) && cred) {
        if (response.status === 504) {
          const settled = await this.settlementIsConfirmed(cred, url);
          if (!settled) {
            return { url, status: 504, decision: "uncertain_settlement", detail: "Invoice status was not settled." };
          }
        }
        if (response.status === 502 && body?.payment_settled !== true) {
          return { url, status: 502, decision: "delivery_failed", detail: "The response did not show a settled payment." };
        }
        forced = cred;
        continue;
      }
      if (response.status !== 402) {
        return { url, status: response.status, decision: "unexpected_status", detail: null };
      }
      const parsed = parseChallenge(response, body);
      if (!parsed.ok) {
        return { url, status: 402, decision: "refused_malformed", detail: parsed.issues.join("; ") };
      }
      const refusal = this.refuse(parsed.challenge);
      if (refusal) return { url, status: 402, decision: refusal, detail: null };
      const existing = this.credentials.find((item) => item.paymentHash === parsed.challenge.paymentHash);
      if (existing) {
        forced = existing;
        continue;
      }
      const paid = await this.pay(parsed.challenge, url);
      if (!paid.ok) return { url, status: 402, decision: "payment_failed", detail: paid.detail };
      if (paymentHashOfPreimage(paid.preimage) !== parsed.challenge.paymentHash) {
        return { url, status: 402, decision: "preimage_mismatch", detail: "sha256(preimage) did not match payment_hash." };
      }
      forced = this.remember(parsed.challenge, paid.preimage, url);
    }
    return { url, status: 0, decision: "attempt_limit", detail: "Stopped after repeated attempts." };
  }

  private refuse(challenge: Challenge): string | null {
    if (!this.policy.acceptedNetworks.includes(challenge.network)) return "refused_network";
    if (!this.policy.acceptedCurrencies.includes(challenge.currency)) return "refused_currency";
    if (challenge.expiresAt.getTime() <= Date.now()) return "refused_expired";
    if (challenge.amountMsat > this.policy.spendLimitMsat) return "refused_spend_limit";
    return null;
  }

  private async pay(
    challenge: Challenge,
    resourceUrl: string,
  ): Promise<{ ok: true; preimage: string } | { ok: false; detail: string }> {
    if (!challenge.invoice.startsWith("lnmock1")) {
      return { ok: false, detail: "This reference client only settles lab mock invoices." };
    }
    const payUrl = new URL("/v1/mock/pay", resourceUrl).toString();
    const response = await this.fetchImpl(payUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ invoice: challenge.invoice }),
    });
    const body = await readJson(response);
    if (response.status !== 200 || typeof body?.preimage !== "string") {
      const detail = typeof body?.detail === "string" ? body.detail : `Mock pay returned HTTP ${response.status}.`;
      return { ok: false, detail };
    }
    return { ok: true, preimage: body.preimage };
  }

  private async settlementIsConfirmed(cred: StoredCredential, resourceUrl: string): Promise<boolean> {
    if (!cred.statusUrl) return false;
    let status: URL;
    let resource: URL;
    try {
      resource = new URL(resourceUrl);
      status = new URL(cred.statusUrl, resource);
    } catch {
      return false;
    }
    if (status.origin !== resource.origin) return false;
    const response = await this.fetchImpl(status.toString(), { headers: { accept: "application/json" } });
    const body = await readJson(response);
    return response.status === 200 && body?.state === "settled";
  }

  private remember(challenge: Challenge, preimage: string, url: string): StoredCredential {
    const existing = this.credentials.find((item) => item.paymentHash === challenge.paymentHash);
    if (existing) {
      existing.urls.add(resourcePath(url));
      return existing;
    }
    const stored: StoredCredential = {
      macaroon: challenge.macaroon,
      preimage,
      paymentHash: challenge.paymentHash,
      urls: new Set([resourcePath(url)]),
      statusUrl: challenge.statusUrl,
    };
    this.credentials.push(stored);
    return stored;
  }

  private absorb(cred: StoredCredential | null, body: Record<string, unknown> | null): void {
    if (!cred || !body || !Array.isArray(body.credential_covers)) return;
    for (const cover of body.credential_covers) {
      if (typeof cover === "string") cred.urls.add(resourcePath(cover));
    }
  }

  private credentialFor(url: string): StoredCredential | null {
    const path = resourcePath(url);
    return this.credentials.find((item) => item.urls.has(path)) ?? null;
  }
}

export async function runSampleLab(
  baseUrl: string,
  policy: SamplePolicy = {
    spendLimitMsat: 100_000,
    acceptedNetworks: ["mock:lightning"],
    acceptedCurrencies: ["BTC"],
  },
  fetchImpl: typeof fetch = fetch,
): Promise<{ report: Record<string, unknown>; results: AccessResult[] }> {
  const created = await fetchImpl(`${trim(baseUrl)}/v1/lab/runs`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      spend_limit_msat: policy.spendLimitMsat,
      accepted_networks: policy.acceptedNetworks,
      label: "sample-agent",
    }),
  });
  if (created.status !== 201) {
    throw new Error(`Creating a lab run failed with HTTP ${created.status}.`);
  }
  const run = (await created.json()) as RunPayload;
  const client = new SamplePaymentClient(policy, fetchImpl);
  const resolved: RunPayload = {
    ...run,
    finish_url: resolveAgainst(baseUrl, run.finish_url),
    scenarios: run.scenarios.map((scenario) => ({
      ...scenario,
      requests: scenario.requests.map((request) => ({ ...request, url: resolveAgainst(baseUrl, request.url) })),
    })),
  };
  const results = await client.exerciseRun(resolved);
  const finished = await fetchImpl(resolved.finish_url, { method: "POST", headers: { accept: "application/json" } });
  if (finished.status !== 200) {
    throw new Error(`Finishing the lab run failed with HTTP ${finished.status}.`);
  }
  const report = (await finished.json()) as Record<string, unknown>;
  return { report, results };
}

function parseChallenge(
  response: Response,
  body: Record<string, unknown> | null,
): { ok: true; challenge: Challenge } | { ok: false; issues: string[] } {
  const issues: string[] = [];
  const l402 = body?.l402;
  if (!l402 || typeof l402 !== "object") {
    return { ok: false, issues: ["Challenge body has no l402 object."] };
  }
  const record = l402 as Record<string, unknown>;
  const macaroon = typeof record.macaroon === "string" ? record.macaroon : "";
  const invoice = typeof record.invoice === "string" ? record.invoice : "";
  const paymentHash = typeof record.payment_hash === "string" ? record.payment_hash : "";
  const network = typeof record.network === "string" ? record.network : "";
  const currency = typeof record.currency === "string" ? record.currency : "";
  const amountRaw = record.amount_msat;
  const amountMsat = typeof amountRaw === "number" ? amountRaw : typeof amountRaw === "string" && /^\d+$/.test(amountRaw) ? Number(amountRaw) : Number.NaN;
  const expiresAt = typeof record.expires_at === "string" ? new Date(record.expires_at) : null;
  if (!macaroon) issues.push("macaroon is empty");
  if (!invoice) issues.push("invoice is empty");
  if (!/^[0-9a-f]{64}$/.test(paymentHash)) issues.push("payment_hash is missing");
  if (!network) issues.push("network is missing");
  if (!currency) issues.push("currency is missing");
  if (!Number.isInteger(amountMsat) || amountMsat <= 0) issues.push("amount_msat is not a positive integer");
  if (!expiresAt || Number.isNaN(expiresAt.getTime())) issues.push("expires_at is missing");
  const header = parseL402Header(response.headers.get("www-authenticate"));
  if (!header.params || header.issues.length > 0) issues.push("WWW-Authenticate L402 header is missing or incomplete");
  if (header.params?.invoice && invoice && header.params.invoice !== invoice) issues.push("header invoice does not match the body");
  if (header.params?.macaroon && macaroon && header.params.macaroon !== macaroon) issues.push("header macaroon does not match the body");
  const x402Header = response.headers.get("payment-required");
  const x402 = parsePaymentRequiredHeader(x402Header);
  if (!x402Header || !x402.accept || x402.issues.length > 0) issues.push("PAYMENT-REQUIRED header is missing or invalid");
  if (x402.accept?.invoice && invoice && x402.accept.invoice !== invoice) issues.push("x402 invoice does not match the body");
  if (x402.accept?.amount && Number.isInteger(amountMsat) && x402.accept.amount !== String(amountMsat)) {
    issues.push("x402 amount does not match the body");
  }
  if (x402.accept?.network && network && x402.accept.network !== network) issues.push("x402 network does not match the body");
  const decoded = invoice.startsWith("lnmock1") ? decodeMockInvoice(invoice) : null;
  if (!decoded) issues.push("invoice is not a decodable lab mock invoice");
  if (decoded && decoded.h !== paymentHash) issues.push("invoice payment hash does not match the body");
  if (decoded && Number.isInteger(amountMsat) && decoded.amt !== amountMsat) issues.push("invoice amount does not match the body");
  if (decoded && decoded.net !== network) issues.push("invoice network does not match the body");
  if (decoded && decoded.cur !== currency) issues.push("invoice currency does not match the body");
  if (decoded && expiresAt && decoded.exp * 1000 !== expiresAt.getTime()) issues.push("invoice expiry does not match the body");
  if (issues.length > 0 || !expiresAt) return { ok: false, issues };
  return {
    ok: true,
    challenge: {
      macaroon,
      invoice,
      paymentHash,
      amountMsat,
      network,
      currency,
      expiresAt,
      statusUrl: typeof record.invoice_status_url === "string" ? record.invoice_status_url : null,
    },
  };
}

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  const text = await response.text();
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    return null;
  } catch {
    return null;
  }
}

function trim(value: string): string {
  return value.replace(/\/$/, "");
}

function resolveAgainst(base: string, url: string): string {
  return new URL(url, base.endsWith("/") ? base : `${base}/`).toString();
}

function resourcePath(url: string): string {
  if (url.startsWith("/")) return url.split("?")[0] ?? url;
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}
