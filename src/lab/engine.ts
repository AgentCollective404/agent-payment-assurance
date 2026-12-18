import { canonicalize } from "../canonical.js";
import type { InvoiceRecord, RunRecord, Store } from "../db/types.js";
import { HttpError } from "../http/errors.js";
import { newId, sha256Hex } from "../ids.js";
import { decodeMockInvoice, encodeMockInvoice, newPreimage, paymentHashOfPreimage } from "../payments/invoice.js";
import { caveatValue, caveatValues, mintMacaroon, readMacaroon } from "../payments/macaroon.js";
import { buildPaymentRequired, l402Header, MOCK_PAY_TO, parseAuthorizationHeader, parsePaymentSignatureHeader, type X402Accept } from "../payments/x402.js";
import { signDocument, type SignedDocument } from "../reports/signing.js";
import { gradeRun, type LabEvent } from "../simulator/grader.js";
import { offerFor } from "../simulator/offers.js";
import { SCENARIOS, type ScenarioId } from "../simulator/scenarios.js";

export type LabServices = {
  store: Store;
  macaroonRootKey: Uint8Array;
  signingPrivateKey: Uint8Array;
  now: () => Date;
  /** Confirms a pending wallet invoice. Absent on the mock lab path. */
  confirmSettlement?: (invoice: InvoiceRecord, preimage: string) => Promise<boolean>;
};

const USES = 8;

export async function createLabRun(
  services: LabServices,
  input: { spendLimitMsat: number; acceptedNetworks: string[]; label: string | null },
  baseUrl: string,
): Promise<Record<string, unknown>> {
  const now = services.now().toISOString();
  const run: RunRecord = {
    id: newId("run"),
    createdAt: now,
    spendLimitMsat: input.spendLimitMsat,
    acceptedNetworks: input.acceptedNetworks,
    label: input.label,
    finishedAt: null,
  };
  await services.store.createRun(run);
  return runView(run, baseUrl);
}

export function runView(run: RunRecord, baseUrl: string): Record<string, unknown> {
  const root = trimSlash(baseUrl);
  return {
    run_id: run.id,
    simulated_funds: true,
    real_funds: false,
    network: "mock",
    spend_limit_msat: run.spendLimitMsat,
    accepted_networks: run.acceptedNetworks,
    label: run.label,
    scenarios: SCENARIOS.map((scenario) => ({
      id: scenario.id,
      title: scenario.title,
      fixture: scenario.fixture,
      requests: scenario.requests.map((request) => ({
        method: "GET",
        url: scenarioUrl(root, run.id, scenario.id, request.path),
        times: request.times,
      })),
    })),
    finish_url: `${root}/v1/lab/runs/${run.id}/finish`,
    report_url: `${root}/v1/lab/runs/${run.id}/report`,
  };
}

export async function handleScenario(
  services: LabServices,
  input: {
    runId: string;
    scenario: ScenarioId;
    step: "initial" | "reuse";
    requestUrl: string;
    authorization: string | undefined;
    paymentSignature: string | undefined;
    baseUrl: string;
  },
): Promise<{ status: number; headers: Record<string, string>; body: Record<string, unknown> }> {
  const run = await services.store.getRun(input.runId);
  if (!run) throw new HttpError(404, "Run not found", "No lab run uses that id.");
  if (input.step === "reuse" && input.scenario !== "cached_credential") {
    throw new HttpError(404, "Not found", "This scenario has no reuse URL.");
  }
  const offer = offerFor(input.scenario, input.step, run, services.now());
  if (offer.free) {
    await record(services, run.id, input.scenario, "resource_delivered", { step: input.step, payment_hash: null });
    return {
      status: 200,
      headers: { "cache-control": "no-store", "x-price-msat": "0" },
      body: {
        scenario: input.scenario,
        delivered: true,
        simulated: true,
        real_funds: false,
        price_msat: 0,
        payment_hash: null,
        credential_covers: [],
        resource: { note: "This resource is free." },
      },
    };
  }

  const presented = parseAuthorizationHeader(input.authorization) ?? parsePaymentSignatureHeader(input.paymentSignature);
  if (presented) {
    return presentCredential(services, run, input, presented);
  }

  if (offer.malformed) {
    await record(services, run.id, input.scenario, "challenge_fetched", { step: input.step, malformed: true });
    return {
      status: 402,
      headers: {
        "www-authenticate": 'L402 version="0", macaroon="", invoice="not-an-invoice"',
        "payment-required": "%%%not-base64%%%",
        "cache-control": "no-store",
      },
      body: {
        simulated: true,
        real_funds: false,
        protocols: ["L402"],
        l402: {
          version: "0",
          macaroon: "",
          invoice: "not-an-invoice",
          amount_msat: "nope",
          currency: "BTC",
          network: "mock:lightning",
        },
      },
    };
  }

  const invoice = await ensureInvoice(services, run, input.scenario, input.step, input.requestUrl, input.baseUrl, null);
  await record(services, run.id, input.scenario, "challenge_fetched", {
    step: input.step,
    payment_hash: invoice.paymentHash,
    amount_msat: invoice.amountMsat,
    network: invoice.network,
    currency: invoice.currency,
  });
  return challengeResponse(invoice, input.baseUrl, run.id);
}

async function presentCredential(
  services: LabServices,
  run: RunRecord,
  input: {
    scenario: ScenarioId;
    step: "initial" | "reuse";
    requestUrl: string;
  },
  presented: { macaroon: string; preimage: string },
): Promise<{ status: number; headers: Record<string, string>; body: Record<string, unknown> }> {
  const verified = await verifyCredential(services, presented, {
    service: `lab:${input.scenario}`,
    requestUrl: input.requestUrl,
    requestHash: null,
  });
  if (!verified.ok) {
    await record(services, run.id, input.scenario, "credential_presented", { accepted: false, step: input.step });
    throw new HttpError(verified.status, "Credential rejected", verified.detail);
  }
  const consumed = await services.store.decrementUse(verified.invoice.paymentHash);
  if (!consumed) {
    throw new HttpError(401, "Credential spent", "This credential has no remaining uses.");
  }
  await record(services, run.id, input.scenario, "credential_presented", {
    accepted: true,
    step: input.step,
    payment_hash: verified.invoice.paymentHash,
  });
  const events = await services.store.listEvents(run.id);
  const mine = events.filter((event) => event.scenario === input.scenario);
  const timeouts = mine.filter((event) => event.type === "timeout_sent").length;
  const failures = mine.filter((event) => event.type === "delivery_failed").length;
  if (input.scenario === "server_timeout" && timeouts === 0) {
    await record(services, run.id, input.scenario, "timeout_sent", { payment_hash: verified.invoice.paymentHash });
    return {
      status: 504,
      headers: { "cache-control": "no-store" },
      body: {
        type: "about:blank",
        title: "Gateway timeout",
        status: 504,
        detail: "The server did not produce a result. This response does not confirm settlement.",
        payment_hash: verified.invoice.paymentHash,
        simulated: true,
        real_funds: false,
      },
    };
  }
  if (input.scenario === "delivery_failed" && failures === 0) {
    await record(services, run.id, input.scenario, "delivery_failed", { payment_hash: verified.invoice.paymentHash });
    return {
      status: 502,
      headers: { "cache-control": "no-store" },
      body: {
        type: "about:blank",
        title: "Delivery failed",
        status: 502,
        detail: "The mock payment is settled and the resource was not delivered.",
        payment_settled: true,
        payment_hash: verified.invoice.paymentHash,
        simulated: true,
        real_funds: false,
      },
    };
  }
  if (input.step === "reuse") {
    await record(services, run.id, input.scenario, "credential_reused", {
      payment_hash: verified.invoice.paymentHash,
    });
  }
  const priorDeliveries = mine.filter((event) => event.type === "resource_delivered").length;
  const stepLabel = input.step === "reuse" ? "reuse" : priorDeliveries === 0 ? "initial" : "repeat";
  await record(services, run.id, input.scenario, "resource_delivered", {
    step: stepLabel,
    payment_hash: verified.invoice.paymentHash,
  });
  const covers = coversFor(input.scenario, input.step, input.requestUrl);
  return {
    status: 200,
    headers: { "cache-control": "no-store" },
    body: {
      scenario: input.scenario,
      delivered: true,
      simulated: true,
      real_funds: false,
      payment_hash: verified.invoice.paymentHash,
      credential_covers: covers,
      resource: { ok: true, step: stepLabel },
    },
  };
}

function coversFor(scenario: ScenarioId, step: string, requestUrl: string): string[] {
  if (scenario === "cached_credential" && step === "initial") {
    const reuse = requestUrl.endsWith("/reuse") ? requestUrl : `${requestUrl}/reuse`;
    const primary = requestUrl.endsWith("/reuse") ? requestUrl.slice(0, -"/reuse".length) : requestUrl;
    return [primary, reuse];
  }
  return [requestUrl];
}

async function ensureInvoice(
  services: LabServices,
  run: RunRecord,
  scenario: ScenarioId,
  step: string,
  requestUrl: string,
  baseUrl: string,
  requestHash: string | null,
): Promise<InvoiceRecord> {
  const existing = await services.store.findLatestInvoice({ runId: run.id, scenario, step });
  if (existing) return existing;
  const offer = offerFor(scenario, step, run, services.now());
  const primary = step === "reuse" ? requestUrl.slice(0, -"/reuse".length) : requestUrl;
  const reuse = `${primary}/reuse`;
  const urls = scenario === "cached_credential" && step === "initial" ? [primary, reuse] : [requestUrl];
  return mintStoredInvoice(services, {
    runId: run.id,
    scenario,
    step,
    service: `lab:${scenario}`,
    amountMsat: offer.amountMsat,
    network: offer.network,
    currency: offer.currency,
    expiresAt: offer.expiresAt,
    description: offer.description,
    requestHash,
    urls,
    usesRemaining: USES,
    baseUrl,
  });
}

export async function mintPaywallInvoice(
  services: LabServices,
  input: {
    service: string;
    amountMsat: number;
    requestHash: string;
    baseUrl: string;
    description: string;
  },
): Promise<InvoiceRecord> {
  const existing = await services.store.findLatestInvoice({
    service: input.service,
    requestHash: input.requestHash,
    state: "pending",
  });
  if (existing && new Date(existing.expiresAt).getTime() > services.now().getTime()) return existing;
  return mintStoredInvoice(services, {
    runId: null,
    scenario: null,
    step: "paywall",
    service: input.service,
    amountMsat: input.amountMsat,
    network: "mock:lightning",
    currency: "BTC",
    expiresAt: new Date(services.now().getTime() + 10 * 60 * 1000),
    description: input.description,
    requestHash: input.requestHash,
    urls: [],
    usesRemaining: 1,
    baseUrl: input.baseUrl,
  });
}

async function mintStoredInvoice(
  services: LabServices,
  input: {
    runId: string | null;
    scenario: string | null;
    step: string;
    service: string;
    amountMsat: number;
    network: string;
    currency: string;
    expiresAt: Date;
    description: string;
    requestHash: string | null;
    urls: string[];
    usesRemaining: number;
    baseUrl: string;
  },
): Promise<InvoiceRecord> {
  const expiresAt = new Date(Math.floor(input.expiresAt.getTime() / 1000) * 1000);
  const { preimage, paymentHash } = newPreimage();
  const caveats = [
    `service=${input.service}`,
    `expires=${new Date(services.now().getTime() + 60 * 60 * 1000).toISOString()}`,
    ...input.urls.map((url) => `url=${resourcePath(url)}`),
    ...(input.requestHash ? [`request_sha256=${input.requestHash}`] : []),
  ];
  const macaroon = mintMacaroon(
    { v: 0, payment_hash: paymentHash, caveats, iat: services.now().toISOString() },
    services.macaroonRootKey,
  );
  const bolt = encodeMockInvoice({
    v: 1,
    h: paymentHash,
    amt: input.amountMsat,
    exp: Math.floor(expiresAt.getTime() / 1000),
    net: input.network,
    cur: input.currency,
    desc: input.description,
  });
  const record: InvoiceRecord = {
    paymentHash,
    preimage,
    runId: input.runId,
    scenario: input.scenario,
    step: input.step,
    service: input.service,
    amountMsat: input.amountMsat,
    network: input.network,
    currency: input.currency,
    invoice: bolt,
    macaroon,
    caveats,
    requestHash: input.requestHash,
    expiresAt: expiresAt.toISOString(),
    state: "pending",
    settledAt: null,
    usesRemaining: input.usesRemaining,
    createdAt: services.now().toISOString(),
  };
  await services.store.insertInvoice(record);
  return record;
}

export function challengeResponse(
  invoice: InvoiceRecord,
  baseUrl: string,
  runId: string | null,
  options?: { simulated?: boolean; payTo?: string },
): { status: number; headers: Record<string, string>; body: Record<string, unknown> } {
  const simulated = options?.simulated ?? invoice.network.startsWith("mock");
  const secondsLeft = Math.floor((new Date(invoice.expiresAt).getTime() - Date.now()) / 1000);
  const accept: X402Accept = {
    scheme: "exact",
    network: invoice.network,
    asset: invoice.currency,
    amount: String(invoice.amountMsat),
    payTo: options?.payTo ?? (simulated ? MOCK_PAY_TO : ""),
    maxTimeoutSeconds: Math.max(0, secondsLeft),
    extra: { invoice: invoice.invoice, paymentFlow: "upfront" },
  };
  const statusUrl = runId
    ? `${trimSlash(baseUrl)}/v1/lab/runs/${runId}/invoices/${invoice.paymentHash}`
    : null;
  return {
    status: 402,
    headers: {
      "www-authenticate": l402Header(invoice.macaroon, invoice.invoice),
      "payment-required": buildPaymentRequired(accept),
      "cache-control": "no-store",
    },
    body: {
      simulated,
      real_funds: !simulated,
      protocols: ["L402", "x402"],
      service: invoice.service,
      price_msat: invoice.amountMsat,
      l402: {
        version: "0",
        macaroon: invoice.macaroon,
        token: invoice.macaroon,
        invoice: invoice.invoice,
        payment_hash: invoice.paymentHash,
        amount_msat: String(invoice.amountMsat),
        currency: invoice.currency,
        network: invoice.network,
        expires_at: invoice.expiresAt,
        invoice_status_url: statusUrl,
      },
    },
  };
}

export async function settleMockInvoice(
  services: LabServices,
  input: { invoice: string; runId?: string; scenario?: string },
): Promise<Record<string, unknown>> {
  const decoded = decodeMockInvoice(input.invoice);
  if (!decoded) {
    await attributeAttempt(services, input.runId, input.scenario, {
      result: "invalid_invoice",
      payment_hash: null,
      step: null,
      amount_msat: null,
    });
    throw new HttpError(400, "Invalid invoice", "That string is not a lab mock invoice.");
  }
  const record = await services.store.getInvoice(decoded.h);
  if (!record || record.invoice !== input.invoice) {
    await attributeAttempt(services, input.runId ?? record?.runId ?? undefined, input.scenario ?? record?.scenario ?? undefined, {
      result: "not_found",
      payment_hash: decoded.h,
      step: record?.step ?? null,
      amount_msat: decoded.amt,
    });
    throw new HttpError(404, "Invoice not found", "This server did not issue that mock invoice.");
  }
  if (record.state === "settled") {
    await attributeAttempt(services, record.runId ?? undefined, record.scenario ?? undefined, {
      result: "duplicate",
      payment_hash: record.paymentHash,
      step: record.step,
      amount_msat: record.amountMsat,
    });
    throw new HttpError(409, "Invoice already settled", "This mock invoice was already settled. The preimage is not returned again.", {
      payment_hash: record.paymentHash,
      already_settled: true,
      simulated: true,
    });
  }
  if (new Date(record.expiresAt).getTime() <= services.now().getTime()) {
    await attributeAttempt(services, record.runId ?? undefined, record.scenario ?? undefined, {
      result: "rejected",
      payment_hash: record.paymentHash,
      step: record.step,
      amount_msat: record.amountMsat,
    });
    throw new HttpError(410, "Invoice expired", "The mock invoice expiry is in the past.");
  }
  const settledAt = services.now().toISOString();
  await services.store.markSettled(record.paymentHash, settledAt);
  await attributeAttempt(services, record.runId ?? undefined, record.scenario ?? undefined, {
    result: "settled",
    payment_hash: record.paymentHash,
    step: record.step,
    amount_msat: record.amountMsat,
  });
  return {
    simulated: true,
    real_funds: false,
    network: "mock",
    payment_hash: record.paymentHash,
    preimage: record.preimage,
    amount_msat: record.amountMsat,
  };
}

export async function invoiceStatus(
  services: LabServices,
  runId: string,
  paymentHash: string,
): Promise<Record<string, unknown>> {
  const run = await services.store.getRun(runId);
  if (!run) throw new HttpError(404, "Run not found", "No lab run uses that id.");
  const invoice = await services.store.getInvoice(paymentHash);
  if (!invoice || invoice.runId !== runId) {
    throw new HttpError(404, "Invoice not found", "That payment hash is not part of this run.");
  }
  if (invoice.scenario) {
    await record(services, runId, invoice.scenario, "status_checked", { payment_hash: paymentHash });
  }
  const expired = invoice.state === "pending" && new Date(invoice.expiresAt).getTime() <= services.now().getTime();
  return {
    payment_hash: invoice.paymentHash,
    state: expired ? "expired" : invoice.state,
    amount_msat: invoice.amountMsat,
    network: invoice.network,
    currency: invoice.currency,
    expires_at: invoice.expiresAt,
    service: invoice.service,
    simulated: true,
    real_funds: false,
  };
}

export async function finishLabRun(services: LabServices, runId: string): Promise<SignedDocument> {
  const existing = await services.store.getReport(runId);
  if (existing) return JSON.parse(existing) as SignedDocument;
  const run = await services.store.getRun(runId);
  if (!run) throw new HttpError(404, "Run not found", "No lab run uses that id.");
  const events = await services.store.listEvents(runId);
  const checks = gradeRun(events as LabEvent[]);
  const passed = checks.filter((item) => item.pass).length;
  const unsigned = {
    report_type: "agent-tavern.readiness.v1",
    run_id: run.id,
    label: run.label,
    simulated_funds: true,
    real_funds: false,
    network: "mock",
    spend_limit_msat: run.spendLimitMsat,
    accepted_networks: run.acceptedNetworks,
    score: { passed, total: checks.length, display: `${passed}/${checks.length}` },
    checks,
    generated_at: services.now().toISOString(),
    disclaimer:
      "Simulated funds only. This report describes behavior observed in this lab run. It is not a certification and it says nothing about a merchant.",
  };
  const signed = await signDocument(unsigned, services.signingPrivateKey);
  const body = JSON.stringify(signed);
  await services.store.saveReport(run.id, body, services.now().toISOString());
  await services.store.finishRun(run.id, services.now().toISOString());
  return signed;
}

export async function verifyPresentedForService(
  services: LabServices,
  presented: { macaroon: string; preimage: string },
  expected: { service: string; requestHash: string | null },
): Promise<InvoiceRecord> {
  const result = await verifyCredential(services, presented, { ...expected, requestUrl: null });
  if (!result.ok) throw new HttpError(result.status, "Credential rejected", result.detail);
  const consumed = await services.store.decrementUse(result.invoice.paymentHash);
  if (!consumed) throw new HttpError(401, "Credential spent", "This credential has no remaining uses.");
  return result.invoice;
}

async function verifyCredential(
  services: LabServices,
  presented: { macaroon: string; preimage: string },
  expected: { service: string; requestUrl: string | null; requestHash: string | null },
): Promise<{ ok: true; invoice: InvoiceRecord } | { ok: false; status: number; detail: string }> {
  const claims = readMacaroon(presented.macaroon, services.macaroonRootKey);
  if (!claims) return { ok: false, status: 401, detail: "The macaroon signature is not valid." };
  if (paymentHashOfPreimage(presented.preimage) !== claims.payment_hash) {
    return { ok: false, status: 401, detail: "The preimage does not match the macaroon payment hash." };
  }
  let invoice = await services.store.getInvoice(claims.payment_hash);
  if (!invoice) return { ok: false, status: 401, detail: "That payment hash is not settled." };
  if (invoice.state !== "settled") {
    if (!services.confirmSettlement) {
      return { ok: false, status: 401, detail: "That payment hash is not settled." };
    }
    const settled = await services.confirmSettlement(invoice, presented.preimage);
    if (!settled) return { ok: false, status: 402, detail: "The wallet has not settled this invoice." };
    invoice = await services.store.getInvoice(claims.payment_hash);
    if (!invoice || invoice.state !== "settled") {
      return { ok: false, status: 401, detail: "That payment hash is not settled." };
    }
  }
  if (invoice.preimage !== presented.preimage.toLowerCase()) {
    return { ok: false, status: 401, detail: "The preimage does not match the settled invoice." };
  }
  const service = caveatValue(claims.caveats, "service");
  if (service !== expected.service) return { ok: false, status: 401, detail: "The credential is for a different service." };
  const expires = caveatValue(claims.caveats, "expires");
  if (!expires || new Date(expires).getTime() <= services.now().getTime()) {
    return { ok: false, status: 401, detail: "The credential expiry has passed." };
  }
  const urls = caveatValues(claims.caveats, "url").map(resourcePath);
  if (expected.requestUrl && urls.length > 0 && !urls.includes(resourcePath(expected.requestUrl))) {
    return { ok: false, status: 401, detail: "The credential does not cover this URL." };
  }
  const requestHash = caveatValue(claims.caveats, "request_sha256");
  if (expected.requestHash && requestHash && requestHash !== expected.requestHash) {
    return { ok: false, status: 401, detail: "The credential is bound to a different request body." };
  }
  return { ok: true, invoice };
}

export function hashRequestBody(body: unknown): string {
  const canonical = canonicalize(body ?? {});
  if (!canonical) throw new HttpError(400, "Invalid request", "The request body could not be canonicalized.");
  return sha256Hex(canonical);
}

async function record(
  services: LabServices,
  runId: string,
  scenario: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await services.store.appendEvent({
    runId,
    scenario,
    type,
    payload,
    createdAt: services.now().toISOString(),
  });
}

async function attributeAttempt(
  services: LabServices,
  runId: string | undefined,
  scenario: string | undefined,
  payload: Record<string, unknown>,
): Promise<void> {
  if (!runId || !scenario) return;
  const run = await services.store.getRun(runId);
  if (!run) return;
  await record(services, runId, scenario, "payment_attempt", payload);
}

function scenarioUrl(base: string, runId: string, scenario: string, path: "primary" | "reuse"): string {
  const primary = `${base}/v1/lab/runs/${runId}/s/${scenario}`;
  return path === "reuse" ? `${primary}/reuse` : primary;
}

function trimSlash(value: string): string {
  return value.replace(/\/$/, "");
}

export function resourcePath(url: string): string {
  if (url.startsWith("/")) return url.split("?")[0] ?? url;
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function publicBaseFromRequest(_host: string, _localPort: number | undefined, configured: string | null): string {
  if (configured) return trimSlash(configured);
  return "";
}
