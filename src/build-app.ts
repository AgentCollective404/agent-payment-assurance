import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { advancedVerificationReport, diagnosticsReport, preflightReport, quickScan } from "./checks.js";
import { catalogDrift } from "./drift.js";
import { realPaymentsActive, type AppConfig, satsToMsat } from "./config.js";
import { TtlCache } from "./cache.js";
import { classifyActor, experimentCatalog, summarizeExperiments } from "./experiments.js";
import { FailureCounter, isExcludedFailureTraffic } from "./failures.js";
import { FreeUsageCounter, freeUsageKind, isInternalFreeUsage } from "./free-usage.js";
import { newId, sha256Hex } from "./ids.js";
import { publicHttpsBase } from "./public-url.js";
import { ICON_PNG } from "./web/icon.js";
import { renderSkill } from "./web/skill.js";
import { registryServer, renderRobots, serverCard, wellKnownServerCard } from "./discovery.js";
import { APP_VERSION } from "./version.js";
import {
  TrafficCounter,
  classifyTraffic,
  isPathGroup,
  isTrafficClass,
  utcDay,
  type TrafficDayRow,
} from "./traffic.js";
import {
  FunnelCounter,
  anonymousClientKey,
  audienceOf,
  discoverDocument,
  discoveryHit,
  discoveryPage,
  executionClientId,
  freeExecution,
  couldNotCheckResult,
  mcpToolFailed,
  pricingDocument,
  scanFailureReason,
  referralCategory,
  renderDashboard,
  requestBucket,
  taskOutcome,
  toolSelection,
  type FunnelBucket,
  type FunnelDayRow,
  type PayerDayRow,
} from "./funnel.js";
import { PUBLIC_ORIGIN } from "./version.js";
import type { Store } from "./db/types.js";

declare module "fastify" {
  interface FastifyRequest {
    capturedPayload?: string;
  }
}
import { EXTENSIONS } from "./extensions.js";
import { containsWalletSecret, HttpError, problem, ProviderDisabledError, SsrfError } from "./http/errors.js";
import {
  challengeResponse,
  createLabRun,
  finishLabRun,
  handleScenario,
  hashRequestBody,
  invoiceStatus,
  settleMockInvoice,
  verifyPresentedForService,
  type LabServices,
} from "./lab/engine.js";
import { createMcpHandler, type McpRuntime } from "./mcp/http.js";
import { DisabledPaymentAdapter } from "./payments/disabled-providers.js";
import { assertReceiveOnly, NwcProvider, type NwcWalletInfo } from "./payments/nwc.js";
import type { ReceiveOnlyNwc } from "./payments/nwc-client.js";
import { MockProvider, type PaymentProvider } from "./payments/provider.js";
import { parseAuthorizationHeader, parsePaymentSignatureHeader } from "./payments/x402.js";
import {
  bazaarExtension,
  decodePaymentSignature,
  httpFacilitator,
  paymentRequiredHeader,
  USDC,
  VERIFY_DISCOVERY_DESCRIPTION,
  type Facilitator,
} from "./payments/x402-base.js";
import { cdpFacilitatorAuth } from "./payments/cdp-auth.js";
import { claimNonce, finishNonce, inspectPaymentPayload } from "./payments/x402-guard.js";
import { TERMINAL_DECLINES, terminalDecline, utcMonth } from "./payments/x402-readiness.js";
import { openApiDocument } from "./openapi.js";
import { publicJwk, publicKeyHex, publicKeyOf, signDocument, signingKid, verifyDocument } from "./reports/signing.js";
import { createSafeFetcher, type ChallengeFetcher } from "./scan/fetch.js";
import { PUBLIC_URL_HINT } from "./scan/failure.js";
import { assertPublicHttpUrl } from "./scan/ssrf.js";
import { isScenarioId, SCENARIOS } from "./simulator/scenarios.js";
import { checkSelfReport, WALLET_REQUIREMENTS } from "./wallet/readiness.js";
import { renderLanding } from "./web/landing.js";
import { renderLlms } from "./web/llms.js";

export type Runtime = { publicBaseUrl: string | null };

export type BuildInput = {
  config: AppConfig;
  store: Store;
  now?: () => Date;
  fetcher?: ChallengeFetcher;
  runtime?: Runtime;
  mcpMaxSessions?: number;
  nwc?: ReceiveOnlyNwc;
  nwcInfo?: NwcWalletInfo;
  x402Facilitator?: Facilitator;
  x402ReceiptLookup?: (network: string, transaction: string) => Promise<"confirmed" | "failed" | "pending">;
};

const runBody = z.object({
  spend_limit_msat: z.number().int().positive().max(100_000_000_000),
  accepted_networks: z.array(z.string().regex(/^[A-Za-z0-9:._-]{1,64}$/)).min(1).max(8),
  label: z.string().max(80).optional(),
});

const probeFields = {
  method: z.enum(["GET", "HEAD", "POST"]).optional(),
  json: z.unknown().optional(),
};

const publicUrl = z
  .string({ required_error: PUBLIC_URL_HINT, invalid_type_error: PUBLIC_URL_HINT })
  .min(8, PUBLIC_URL_HINT)
  .max(2048);

const urlBody = z.object({
  url: publicUrl,
  ...probeFields,
});

const driftBody = z.object({
  url: publicUrl,
  expected_amount: z.union([z.string().max(128), z.number()]).optional(),
  expected_network: z.string().max(128).optional(),
  expected_asset: z.string().max(256).optional(),
  catalog_url: publicUrl.optional(),
  method: z.enum(["GET", "HEAD", "POST"]).optional(),
  json: z.unknown().optional(),
});

const payBody = z.object({
  invoice: z.string().min(1).max(20_000),
  run_id: z.string().max(80).optional(),
  scenario: z.string().max(64).optional(),
});

export async function buildApp(input: BuildInput): Promise<FastifyInstance> {
  const config = input.config;
  const runtime = input.runtime ?? { publicBaseUrl: config.publicBaseUrl };
  const now = input.now ?? (() => new Date());
  const fetcher =
    input.fetcher ?? createSafeFetcher({ timeoutMs: config.scanTimeoutMs, maxBytes: config.scanMaxBytes });
  const services: LabServices = {
    store: input.store,
    macaroonRootKey: config.macaroonRootKey,
    signingPrivateKey: config.signingPrivateKey,
    now,
  };
  const publicKey = await publicKeyOf(config.signingPrivateKey);
  const kid = signingKid(publicKey);
  const real = realPaymentsActive(config);
  const verifyCache = new TtlCache<Record<string, unknown>>(config.verifyCacheTtlSec * 1000);
  const paidDay = { day: "", paid: 0, outbound: 0 };
  function bumpDaily(kind: "paid" | "outbound"): boolean {
    const day = utcDay(now());
    if (paidDay.day !== day) {
      paidDay.day = day;
      paidDay.paid = 0;
      paidDay.outbound = 0;
    }
    if (kind === "paid") {
      if (paidDay.paid >= config.x402.dailyPaidLimit) return false;
      paidDay.paid += 1;
      return true;
    }
    if (paidDay.outbound >= config.x402.dailyOutboundLimit) return false;
    paidDay.outbound += 1;
    return true;
  }
  let settlementFailures = 0;
  async function tripPause(reason: string): Promise<void> {
    await input.store.tripPaymentPause(reason, now().toISOString());
  }
  async function realMoneyBlocked(): Promise<boolean> {
    if (config.paymentsDisabled || config.x402.killSwitch) return true;
    const pause = await input.store.getPaymentPause();
    return pause.paused;
  }
  function paymentBucket(request: FastifyRequest): FunnelBucket {
    return requestBucket(request.headers, config.internalClients);
  }
  const freeUsage = new FreeUsageCounter();
  const failures = new FailureCounter();
  const traffic = new TrafficCounter();
  const funnel = new FunnelCounter();
  async function noteFunnel(request: FastifyRequest, metric: string, amount = 0, bucket?: FunnelBucket): Promise<void> {
    const chosen = bucket ?? requestBucket(request.headers, config.internalClients);
    funnel.add(chosen, metric, 1, amount);
    try {
      await input.store.recordFunnelDay({
        day: utcDay(now()),
        bucket: chosen,
        metric,
        count: 1,
        amount,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "funnel rollup failed";
      request.log.warn({ err: message }, "funnel rollup skipped");
    }
  }
  async function recordUse(
    request: FastifyRequest,
    entry: { experiment: string; amountMsat: number; simulated: boolean; requestHash: string | null; paymentHash: string | null; cached: boolean },
  ): Promise<void> {
    const source = headerString(request.headers["x-tavern-client"]) ?? null;
    await input.store.recordExperiment({
      id: newId("exp"),
      createdAt: now().toISOString(),
      experiment: entry.experiment,
      amountMsat: entry.amountMsat,
      simulated: entry.simulated,
      actor: classifyActor(source, entry.simulated, config.internalClients),
      source,
      requestHash: entry.requestHash,
      paymentHash: entry.paymentHash,
      cached: entry.cached,
    });
  }
  if (real && (!input.nwc || !input.nwcInfo)) {
    throw new Error("Real NWC mode requires a receive-only client that already passed the startup check.");
  }
  if (real && input.nwcInfo) assertReceiveOnly(input.nwcInfo.methods);
  const nwcProvider = real && input.nwc && input.nwcInfo ? new NwcProvider(services, input.nwc, input.nwcInfo) : null;
  if (nwcProvider) {
    services.confirmSettlement = (invoice, preimage) => nwcProvider.confirmSettlement(invoice, preimage);
  }
  const provider: PaymentProvider = nwcProvider ?? new MockProvider(services);
  const adapters = [
    new DisabledPaymentAdapter("btcpay", config.reservedAdapters.btcpay),
    new DisabledPaymentAdapter("phoenixd", config.reservedAdapters.phoenixd),
  ];
  const app = Fastify({
    logger:
      config.logLevel === "silent"
        ? false
        : {
            level: config.logLevel,
            redact: ["req.headers.authorization", 'req.headers["payment-signature"]', "preimage", "*.preimage", "nwcConnectionUri", "*.nwcConnectionUri"],
          },
    bodyLimit: 256 * 1024,
  });

  if (config.rateLimitEnabled) {
    await app.register(rateLimit, {
      global: false,
      errorResponseBuilder: (_request, context: { statusCode: number }) =>
        new HttpError(
          context.statusCode,
          "Rate limit exceeded",
          context.statusCode === 403 ? "This address is temporarily blocked." : "Too many requests from this address.",
        ),
    });
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      const detail = error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ");
      const mentionsUrl = error.issues.some((issue) => issue.path.includes("url") || issue.path.includes("catalog_url"));
      return reply
        .code(400)
        .type("application/problem+json")
        .send(problem(400, "Invalid request", mentionsUrl && !detail.includes("https://") ? `${detail}. ${PUBLIC_URL_HINT}` : detail));
    }
    if (error instanceof HttpError) {
      return reply
        .code(error.status)
        .type("application/problem+json")
        .send(problem(error.status, error.title, error.message, error.extra));
    }
    if (error instanceof SsrfError) {
      return reply
        .code(400)
        .type("application/problem+json")
        .send(problem(400, "URL blocked", error.message, { code: error.code }));
    }
    if (error instanceof ProviderDisabledError) {
      return reply.code(503).type("application/problem+json").send(problem(503, "Payment provider disabled", error.message));
    }
    const statusCode = statusOf(error);
    if (statusCode === 429) {
      return reply.code(429).type("application/problem+json").send(problem(429, "Rate limit exceeded", "Too many requests."));
    }
    if (statusCode >= 400 && statusCode < 500) {
      const detail = error instanceof Error ? error.message : "The request was rejected.";
      return reply.code(statusCode).type("application/problem+json").send(problem(statusCode, "Bad request", detail));
    }
    request.log.error({ err: error }, "request failed");
    return reply.code(500).type("application/problem+json").send(problem(500, "Internal error", "The request could not be completed."));
  });

  app.addHook("onRequest", async (request) => {
    const classified = classifyTraffic(request.headers, request.url, config.internalClients);
    traffic.record(classified.trafficClass, classified.pathGroup, classified.uaToken);
    try {
      await input.store.recordTrafficDay({
        day: utcDay(now()),
        trafficClass: classified.trafficClass,
        pathGroup: classified.pathGroup,
        uaToken: classified.uaToken,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "traffic rollup failed";
      request.log.warn({ err: message }, "traffic rollup skipped");
    }
    const kind = freeUsageKind(request.method, request.url);
    if (!kind) return;
    if (isInternalFreeUsage(request.headers, config.internalClients)) return;
    freeUsage.record(kind);
  });

  app.addHook("onSend", async (request, _reply, payload) => {
    if (typeof payload === "string") request.capturedPayload = payload;
    else if (Buffer.isBuffer(payload)) request.capturedPayload = payload.toString("utf8");
    else if (payload && typeof payload === "object") request.capturedPayload = JSON.stringify(payload);
    return payload;
  });

  app.addHook("onResponse", async (request, reply) => {
    const classified = classifyTraffic(request.headers, request.url, config.internalClients);
    const audience = audienceOf(request.headers, config.internalClients, classified.trafficClass);
    await noteFunnel(request, `audience:${audience}`);
    await noteFunnel(request, `referral:${referralCategory(headerString(request.headers.referer) ?? null)}`);
    if (classified.trafficClass === "ai_crawler" || classified.trafficClass === "search_crawler") {
      await noteFunnel(request, "ai_crawler_visits");
    }
    const page = discoveryPage(request.method, request.url, request.body);
    if (page) {
      await noteFunnel(request, "tool_discovery");
      await noteFunnel(request, "independent_discovery");
      await noteFunnel(request, `disc_page:${page}`);
      await noteFunnel(request, `disc_bot:${classified.uaToken}`);
      await noteFunnel(request, "stage:discovery");
    }
    if ((request.url.split("?")[0] ?? request.url) === "/pricing.json") await noteFunnel(request, "pricing_requests");
    const execution = freeExecution(request.method, request.url, request.body);
    if (execution?.kind === "vet") await noteFunnel(request, "free_vet");
    if (execution?.kind === "drift") await noteFunnel(request, "free_drift");
    if (execution?.kind === "simulator") await noteFunnel(request, "free_simulator");
    if (execution?.kind === "mcp") await noteFunnel(request, `mcp:${execution.tool ?? "unknown"}`);
    const selected = toolSelection(request.method, request.url, request.body);
    const path = request.url.split("?")[0] ?? request.url;
    const paidSelection = selected?.kind === "verify" || selected?.kind === "diagnostics" || selected?.kind === "live_test" || selected?.kind === "regression";
    if (selected) {
      const metric = selected.kind === "mcp" ? `tool_sel:mcp:${selected.tool ?? "unknown"}` : `tool_sel:${selected.kind}`;
      await noteFunnel(request, metric);
      await noteFunnel(request, paidSelection ? "stage:tool_paid" : "stage:tool_free");
      await noteFunnel(request, `endpoint:${request.method} ${path === "/mcp" ? `/mcp:${selected.kind === "mcp" ? selected.tool ?? "unknown" : "mcp"}` : path}`);
      const mcpFailed = path === "/mcp" && mcpToolFailed(request.capturedPayload);
      const incomplete = couldNotCheckResult(request.capturedPayload);
      const technical = reply.statusCode >= 200 && reply.statusCode < 300 && !mcpFailed && !incomplete;
      const failureReason = scanFailureReason(request.capturedPayload);
      if (failureReason && !isExcludedFailureTraffic(request.headers, isInternalFreeUsage(request.headers, config.internalClients))) {
        failures.record(failureReason);
      }
      if (technical) {
        await noteFunnel(request, "successful_executions");
        await noteFunnel(request, "stage:technical_success");
        const clientKey = anonymousClientKey(request.headers);
        if (clientKey) {
          const bucket = requestBucket(request.headers, config.internalClients);
          const day = utcDay(now());
          funnel.noteExecutionClient(bucket, clientKey, day);
          try {
            await input.store.recordPayerDay({ day, payerId: executionClientId(clientKey), bucket });
          } catch (error) {
            const message = error instanceof Error ? error.message : "execution client rollup failed";
            request.log.warn({ err: message }, "execution client rollup skipped");
          }
        }
      }
      const outcome = taskOutcome(path, reply.statusCode, request.capturedPayload, mcpFailed);
      await noteFunnel(request, `outcome:${outcome}`);
      if (outcome === "problem_identified" || outcome === "conclusion") {
        await noteFunnel(request, "stage:task_completed");
      }
    }
    if (reply.statusCode === 402) {
      await noteFunnel(request, "payment_challenges");
      await noteFunnel(request, "stage:payment_challenge");
    }
    const paidPath = path === "/v1/verify" || path === "/v1/diagnostics" || path === "/v1/live-test" || path === "/v1/regression";
    if (paidPath && (request.headers.authorization || request.headers["payment-signature"])) {
      await noteFunnel(request, "stage:payment_proof");
    }
    if (paidPath && reply.statusCode === 200 && config.x402.enabled && request.headers["payment-signature"]) {
      const bucket = paymentBucket(request);
      const recorded = bucket === "internal_owner_test" ? "internal_owner_test" : "test";
      await noteFunnel(request, "payment_usdc", Math.round(config.x402.verifyPriceUsd * 1_000_000), recorded);
    } else if (paidPath && reply.statusCode === 200 && request.headers.authorization) {
      const msat =
        path === "/v1/diagnostics"
          ? config.prices.deepDiagnosticsSats * 1000
          : path === "/v1/live-test"
            ? config.prices.liveTestSats * 1000
            : path === "/v1/regression"
              ? config.prices.regressionSats * 1000
              : config.prices.advancedSats * 1000;
      await noteFunnel(request, "payment_lightning", msat, "test");
    }
    if (paidPath && reply.statusCode === 200 && real && (request.headers.authorization || request.headers["payment-signature"])) {
      await noteFunnel(request, "stage:settled_external");
    }
  });

  app.addHook("onRequest", async (request, reply) => {
    if (!config.labDisabled) return;
    if (discoveryAllowed(request.method, request.url)) return;
    return reply
      .code(503)
      .type("application/problem+json")
      .send(problem(503, "Lab disabled", "LAB_DISABLED is set. Simulator, scan, and paid routes are off."));
  });

  app.addHook("preHandler", async (request) => {
    if (containsWalletSecret(request.body)) {
      throw new HttpError(400, "Wallet secret rejected", "This service does not accept wallet seeds or private keys.");
    }
  });

  const mcpRuntime: McpRuntime = {
    config,
    services,
    fetcher,
    baseUrl: () => currentBase(null, runtime, config),
  };
  const mcp = createMcpHandler(mcpRuntime, { maxSessions: input.mcpMaxSessions ?? 200 });
  app.addHook("onClose", async () => {
    await mcp.close();
  });

  app.get("/icon.png", async (_request, reply) => {
    return reply.type("image/png").send(ICON_PNG);
  });

  app.get("/", async (request, reply) => {
    const accept = request.headers.accept ?? "";
    if (request.query && typeof request.query === "object" && "format" in request.query && request.query.format === "json") {
      return jsonOverview(config);
    }
    if (accept.includes("application/json") && !accept.includes("text/html") && !accept.includes("*/*")) {
      return jsonOverview(config);
    }
    return reply.type("text/html; charset=utf-8").send(renderLanding(config));
  });

  app.get("/llms.txt", async (_request, reply) => {
    return reply
      .header("cache-control", "public, max-age=300")
      .header("access-control-allow-origin", "*")
      .type("text/plain; charset=utf-8")
      .send(renderLlms(config));
  });

  app.get("/skill.md", async (_request, reply) => {
    return reply
      .header("cache-control", "public, max-age=300")
      .header("access-control-allow-origin", "*")
      .type("text/markdown; charset=utf-8")
      .send(renderSkill());
  });

  app.get("/openapi.json", async (_request, reply) => {
    return reply
      .header("cache-control", "public, max-age=300")
      .header("access-control-allow-origin", "*")
      .send(openApiDocument(config));
  });

  app.get("/robots.txt", async (_request, reply) => {
    return reply
      .header("cache-control", "public, max-age=300")
      .type("text/plain; charset=utf-8")
      .send(renderRobots());
  });

  app.get("/.well-known/mcp.json", async (_request, reply) => {
    return reply
      .header("cache-control", "public, max-age=300")
      .header("access-control-allow-origin", "*")
      .type("application/json")
      .send(registryServer());
  });
  app.get("/.well-known/mcp/server-card.json", async (_request, reply) => {
    return reply
      .header("cache-control", "public, max-age=300")
      .header("access-control-allow-origin", "*")
      .type("application/json")
      .send(wellKnownServerCard());
  });
  app.get("/mcp/server-card", async (_request, reply) => {
    return reply
      .header("cache-control", "public, max-age=300")
      .header("access-control-allow-origin", "*")
      .type("application/mcp-server-card+json")
      .send(serverCard());
  });

  app.get("/status", async () => statusBody(config, adapters, input.nwcInfo));
  app.get("/health", async () => statusBody(config, adapters, input.nwcInfo));

  app.get("/v1/signing-key", async (_request, reply) => {
    return reply.header("access-control-allow-origin", "*").send(keyBody(publicKey, kid));
  });

  app.get("/.well-known/jwks.json", async (_request, reply) => {
    return reply.header("access-control-allow-origin", "*").header("cache-control", "public, max-age=300").send({
      keys: [publicJwk(publicKey, kid)],
    });
  });

  app.post("/v1/reports/verify", async (request) => {
    if (!request.body || typeof request.body !== "object") {
      throw new HttpError(400, "Invalid request", "Send the signed report as JSON.");
    }
    const result = await verifyDocument(request.body as Record<string, unknown>, publicKey);
    return { valid: result.valid, reason: result.reason };
  });

  app.get("/v1/wallet/readiness", async () => ({
    self_reported_check: "/v1/wallet/check",
    disclaimer: "This list is what a payment client needs to support. It does not connect to a wallet.",
    requirements: WALLET_REQUIREMENTS,
  }));

  app.post("/v1/wallet/check", async (request) => {
    const flags: Record<string, boolean> = {};
    if (request.body && typeof request.body === "object" && !Array.isArray(request.body)) {
      for (const [key, value] of Object.entries(request.body as Record<string, unknown>)) {
        if (typeof value === "boolean") flags[key] = value;
      }
    }
    return checkSelfReport(flags);
  });

  app.get("/v1/lab/scenarios", async () => ({
    simulated_funds: true,
    scenarios: SCENARIOS,
  }));

  app.post("/v1/scan", limit(config), async (request) => {
    const body = parseBody(urlBody, request.body);
    return quickScan(fetcher, body.url, now(), { method: body.method, json: body.json });
  });

  app.post("/v1/drift", limit(config), async (request) => {
    const body = parseBody(driftBody, request.body);
    return catalogDrift(fetcher, body, now());
  });

  app.post("/v1/lab/runs", limit(config, config.runRateLimitMax), async (request, reply) => {
    const body = parseBody(runBody, request.body);
    const created = await createLabRun(
      services,
      {
        spendLimitMsat: body.spend_limit_msat,
        acceptedNetworks: body.accepted_networks,
        label: body.label ?? null,
      },
      currentBase(request, runtime, config),
    );
    return reply.code(201).send(created);
  });

  app.post("/v1/lab/runs/:runId/finish", limit(config, config.runRateLimitMax), async (request) => {
    const { runId } = parseParams(request.params);
    const report = await finishLabRun(services, runId);
    await recordUse(request, { experiment: "failure_simulator", amountMsat: 0, simulated: true, requestHash: null, paymentHash: null, cached: false });
    return report;
  });

  app.get("/v1/lab/runs/:runId/report", async (request) => {
    const { runId } = parseParams(request.params);
    const report = await input.store.getReport(runId);
    if (!report) throw new HttpError(404, "Report not ready", "Finish the run before requesting the report.");
    return JSON.parse(report) as unknown;
  });

  app.get("/v1/lab/runs/:runId/invoices/:paymentHash", limit(config, config.runRateLimitMax), async (request) => {
    const params = z.object({ runId: z.string().min(1), paymentHash: z.string().regex(/^[0-9a-f]{64}$/) }).parse(request.params);
    return invoiceStatus(services, params.runId, params.paymentHash);
  });

  app.get("/v1/lab/runs/:runId/s/:scenario", limit(config, config.runRateLimitMax), async (request, reply) => {
    return scenarioReply(services, config, runtime, request, reply, "initial");
  });

  app.get("/v1/lab/runs/:runId/s/:scenario/reuse", limit(config, config.runRateLimitMax), async (request, reply) => {
    return scenarioReply(services, config, runtime, request, reply, "reuse");
  });

  app.post("/v1/mock/pay", limit(config, config.runRateLimitMax), async (request) => {
    const body = parseBody(payBody, request.body);
    const scenario = body.scenario && isScenarioId(body.scenario) ? body.scenario : undefined;
    return settleMockInvoice(services, {
      invoice: body.invoice,
      ...(body.run_id ? { runId: body.run_id } : {}),
      ...(scenario ? { scenario } : {}),
    });
  });

  app.post("/v1/diagnostics", limit(config), async (request, reply) => {
    if (config.x402.enabled || real) {
      return reply.code(503).send({ error: "Only POST /v1/verify can take payment.", charged: false });
    }
    const body = parseBody(urlBody, request.body);
    assertPublicHttpUrl(body.url);
    const paid = await takePayment(provider, services, config, runtime, request, reply, "diagnostics", config.prices.deepDiagnosticsSats, body);
    if (!paid) return;
    await recordUse(request, {
      experiment: "deep_diagnostics",
      amountMsat: paid.amountMsat,
      simulated: !real,
      requestHash: hashRequestBody(body),
      paymentHash: paid.paymentHash,
      cached: false,
    });
    return diagnosticsReport(fetcher, body.url, { paymentHash: paid.paymentHash, amountMsat: paid.amountMsat, simulated: !real }, config.signingPrivateKey, now());
  });

  app.post("/v1/vet", limit(config), async (request) => {
    const body = parseBody(urlBody, request.body);
    assertPublicHttpUrl(body.url);
    if (config.prices.preflightSats !== 0) {
      throw new HttpError(500, "Price configuration", "The free preflight price is not zero. Set PRICE_PREFLIGHT_SATS=0.");
    }
    const report = await preflightReport(fetcher, body.url, now(), { method: body.method, json: body.json });
    await recordUse(request, { experiment: "preflight", amountMsat: 0, simulated: false, requestHash: hashRequestBody(body), paymentHash: null, cached: false });
    return report;
  });

  app.post("/v1/verify", limit(config), async (request, reply) => {
    if (config.x402.enabled && !headerString(request.headers["payment-signature"])) {
      await settleX402(request, reply, "/v1/verify");
      return;
    }
    const body = parseBody(urlBody, request.body);
    assertPublicHttpUrl(body.url);
    const requestHash = hashRequestBody({ url: body.url, tier: "advanced" });
    if (config.x402.enabled) {
      if (!bumpDaily("outbound")) {
        return reply.code(429).send({ error: "Daily outbound-check limit reached.", charged: false });
      }
      const settled = await settleX402(request, reply, body.url);
      if (!settled) return;
    }
    const paid = config.x402.enabled
      ? { paymentHash: "x402", amountMsat: 0 }
      : await takePayment(provider, services, config, runtime, request, reply, "advanced_verification", config.prices.advancedSats, body);
    if (!paid) return;
    if (config.x402.enabled) {
      const signature = headerString(request.headers["payment-signature"]);
      const payload = decodePaymentSignature(signature);
      const inspected = inspectPaymentPayload(payload, {
        network: config.x402.network,
        amount: String(Math.round(config.x402.verifyPriceUsd * 1_000_000)),
        payTo: config.x402.payTo ?? "",
        nowSec: Math.floor(now().getTime() / 1000),
      });
      const settledRow = inspected.ok ? await input.store.getSettledPayment(inspected.nonce) : null;
      if (!settledRow) {
        await tripPause("paid_result_without_settlement");
        return reply.code(503).send({ error: "Paid result blocked because settlement is not confirmed.", charged: false });
      }
    }
    const cached = verifyCache.get(requestHash, now().getTime());
    if (cached) {
      if (config.x402.enabled) await markX402Delivered(request);
      await recordUse(request, {
        experiment: "advanced_verification",
        amountMsat: paid.amountMsat,
        simulated: !real,
        requestHash,
        paymentHash: paid.paymentHash,
        cached: true,
      });
      return { cached: true, charged: true, report: cached };
    }
    let report;
    try {
      const prior = (await input.store.listExperiments()).filter((row) => row.requestHash === requestHash).length;
      report = await advancedVerificationReport(
        fetcher,
        body.url,
        { paymentHash: paid.paymentHash, amountMsat: paid.amountMsat, simulated: !config.x402.enabled && !real },
        prior,
        config.signingPrivateKey,
        now(),
      );
    } catch {
      if (config.x402.enabled) {
        await tripPause("settled_payment_without_delivery");
        return reply.code(502).send({
          error: "Payment settled, but the verification check failed. No report was returned.",
          charged: true,
          settlement: "settled",
        });
      }
      throw new HttpError(502, "Verification failed", "The check failed after payment.");
    }
    if (config.x402.enabled) await markX402Delivered(request);
    verifyCache.set(requestHash, report, now().getTime());
    await recordUse(request, {
      experiment: "advanced_verification",
      amountMsat: paid.amountMsat,
      simulated: !real,
      requestHash,
      paymentHash: paid.paymentHash,
      cached: false,
    });
    return { cached: false, charged: true, report };
  });

  app.post("/v1/regression", limit(config), async (request, reply) => {
    if (config.x402.enabled || real) {
      return reply.code(503).send({ error: "Only POST /v1/verify can take payment.", charged: false });
    }
    const body = parseBody(z.object({ run_id: z.string().min(4).max(80) }), request.body);
    const existing = await input.store.getReport(body.run_id);
    if (!existing) throw new HttpError(404, "Report not ready", "Finish the lab run before requesting a regression report.");
    const requestHash = hashRequestBody({ run_id: body.run_id, tier: "regression" });
    const paid = await takePayment(provider, services, config, runtime, request, reply, "regression_report", config.prices.regressionSats, body);
    if (!paid) return;
    const cached = verifyCache.get(requestHash, now().getTime());
    if (cached) {
      await recordUse(request, {
        experiment: "regression_report",
        amountMsat: paid.amountMsat,
        simulated: !real,
        requestHash,
        paymentHash: paid.paymentHash,
        cached: true,
      });
      return { cached: true, charged: true, report: cached };
    }
    const report = await signDocument(
      {
        report_type: "agent-tavern.regression.v1",
        simulated_payment: !real,
        real_funds: real,
        price_msat: paid.amountMsat,
        payment_hash: paid.paymentHash,
        run_id: body.run_id,
        readiness_report_sha256: sha256Hex(existing),
        disclaimer: "A signed copy of one finished lab run. It is not a certification of a merchant or a wallet.",
      },
      config.signingPrivateKey,
    );
    verifyCache.set(requestHash, report, now().getTime());
    await recordUse(request, {
      experiment: "regression_report",
      amountMsat: paid.amountMsat,
      simulated: !real,
      requestHash,
      paymentHash: paid.paymentHash,
      cached: false,
    });
    return { cached: false, charged: true, report };
  });

  app.post("/v1/live-test", limit(config), async (request, reply) => {
    if (config.x402.enabled || real) {
      return reply.code(503).send({ error: "Only POST /v1/verify can take payment.", charged: false });
    }
    const body = request.body ?? {};
    const paid = await takePayment(provider, services, config, runtime, request, reply, "live_test", config.prices.liveTestSats, body);
    if (!paid) return;
    await recordUse(request, {
      experiment: "live_test",
      amountMsat: paid.amountMsat,
      simulated: !real,
      requestHash: hashRequestBody(body),
      paymentHash: paid.paymentHash,
      cached: false,
    });
    return signDocument(
      {
        report_type: "agent-tavern.live-test.v1",
        provider: provider.id,
        simulated: !real,
        real_funds: real,
        payment_hash: paid.paymentHash,
        amount_msat: paid.amountMsat,
        preimage_verified: true,
        network: real ? (input.nwcInfo?.network ?? "nwc") : "mock",
        note: real
          ? "Settlement was confirmed with lookup_invoice on the owner's receive-only NWC wallet. The server did not spend."
          : "Settlement was simulated by the mock provider. No Lightning payment occurred.",
      },
      config.signingPrivateKey,
    );
  });

  app.get("/pricing.json", async (_request, reply) => {
    return reply.header("cache-control", "public, max-age=300").header("access-control-allow-origin", "*").send(pricingDocument());
  });

  app.get("/api/v1/discover", async (_request, reply) => {
    const origin = config.publicBaseUrl?.startsWith("https://") ? config.publicBaseUrl.replace(/\/$/, "") : PUBLIC_ORIGIN;
    return reply.header("cache-control", "public, max-age=300").header("access-control-allow-origin", "*").send(discoverDocument(origin));
  });

  app.get("/dashboard", async (_request, reply) => {
    const snapshot = await funnelSnapshot();
    return reply.type("text/html; charset=utf-8").send(renderDashboard(snapshot));
  });

  app.post("/v1/ops/x402/resume", async (request, reply) => {
    const token = config.x402.operatorToken;
    const presented = headerString(request.headers["x-tavern-operator"]);
    if (!token || !presented || presented !== token) {
      return reply.code(403).send({ error: "Only a person with the operator token can restart payments.", resumed: false });
    }
    await input.store.clearPaymentPause(now().toISOString());
    return { resumed: true, paused: false };
  });

  app.get("/v1/experiments", async () => ({
    catalog: experimentCatalog(config),
    totals: summarizeExperiments(await input.store.listExperiments()),
    free_usage: freeUsage.snapshot(),
    failures: failures.snapshot(),
    traffic: traffic.snapshot(
      input.store.trafficPersisted(),
      (await input.store.listTrafficDays()).flatMap((row) => {
        if (!isTrafficClass(row.trafficClass) || !isPathGroup(row.pathGroup)) return [];
        return [
          {
            day: row.day,
            trafficClass: row.trafficClass,
            pathGroup: row.pathGroup,
            uaToken: row.uaToken,
            count: row.count,
          } satisfies TrafficDayRow,
        ];
      }),
    ),
    payments_disabled: config.paymentsDisabled,
    real_payments: real,
    funnel: await funnelSnapshot(),
  }));

  async function markX402Delivered(request: FastifyRequest): Promise<void> {
    const signature = headerString(request.headers["payment-signature"]);
    const payload = decodePaymentSignature(signature);
    const inspected = inspectPaymentPayload(payload, {
      network: config.x402.network,
      amount: String(Math.round(config.x402.verifyPriceUsd * 1_000_000)),
      payTo: config.x402.payTo ?? "",
      nowSec: Math.floor(now().getTime() / 1000),
    });
    if (!inspected.ok) return;
    await input.store.markSettledDelivered(inspected.nonce);
    await input.store.markPendingDelivered(inspected.nonce);
    if (inspected.payer) {
      await input.store.recordPayerDay({
        day: utcDay(now()),
        payerId: inspected.payer.toLowerCase(),
        bucket: paymentBucket(request) === "internal_owner_test" ? "internal_owner_test" : "test",
      });
    }
  }

  async function settleX402(
    request: FastifyRequest,
    reply: FastifyReply,
    resourcePath: string,
  ): Promise<boolean> {
    const description = VERIFY_DISCOVERY_DESCRIPTION;
    const origin = config.publicBaseUrl ?? "https://agent-payment-assurance.apps.grok.bot";
    const header = paymentRequiredHeader({
      settings: {
        enabled: true,
        network: config.x402.network,
        payTo: config.x402.payTo,
        facilitatorUrl: config.x402.facilitatorUrl,
        verifyPriceUsd: config.x402.verifyPriceUsd,
        diagnosticsPriceUsd: config.x402.diagnosticsPriceUsd,
      },
      resourceUrl: `${origin}/v1/verify`,
      priceUsd: config.x402.verifyPriceUsd,
      description,
      iconUrl: `${origin}/icon.png`,
    });
    if (await realMoneyBlocked()) {
      reply.code(503).send({ error: "Real payments are stopped. Free tools stay available.", charged: false });
      return false;
    }
    if (
      !config.x402.payTo ||
      !config.x402.approvedPayTo ||
      config.x402.payTo.toLowerCase() !== config.x402.approvedPayTo.toLowerCase()
    ) {
      await tripPause("receiving_address_mismatch");
      reply.code(503).send({ error: "Receiving address mismatch. Payments are paused.", charged: false });
      return false;
    }
    const signature = headerString(request.headers["payment-signature"]);
    if (!signature) {
      reply.code(402).header("PAYMENT-REQUIRED", header).send({
        error: "PAYMENT-SIGNATURE header is required",
        x402Version: 2,
        charged: false,
      });
      return false;
    }
    const payload = decodePaymentSignature(signature);
    const amount = String(Math.round(config.x402.verifyPriceUsd * 1_000_000));
    const inspected = inspectPaymentPayload(payload, {
      network: config.x402.network,
      amount,
      payTo: config.x402.payTo ?? "",
      nowSec: Math.floor(now().getTime() / 1000),
    });
    if (!inspected.ok) {
      reply.code(402).header("PAYMENT-REQUIRED", header).send({ error: inspected.reason, x402Version: 2, charged: false });
      return false;
    }
    const existingSettled = await input.store.getSettledPayment(inspected.nonce);
    if (existingSettled?.delivered) {
      reply.code(409).send({ error: "payment proof already used", charged: false });
      return false;
    }
    const pending = await input.store.getPendingSettlement(inspected.nonce);
    const claim = existingSettled || pending ? "ok" : claimNonce(inspected.nonce, now().getTime());
    if (claim !== "ok") {
      reply.code(409).send({ error: claim === "replay" ? "payment proof already used" : "payment proof already in progress", charged: false });
      return false;
    }
    const day = utcDay(now());
    const month = utcMonth(now());
    const payer = inspected.payer;
    if (!existingSettled) {
      const daily = await input.store.countSettledPayments({ day });
      const monthly = await input.store.countSettledPayments({ month });
      const payerDaily = payer ? await input.store.countSettledPayments({ day, payer }) : 0;
      if (
        daily >= config.x402.dailyPaidLimit ||
        monthly >= config.x402.monthlySettlementLimit ||
        (payer && payerDaily >= config.x402.dailyPayerLimit)
      ) {
        finishNonce(inspected.nonce, false, now().getTime());
        reply.code(429).send({ error: "Payment cap reached. No payment was requested.", charged: false });
        return false;
      }
    }
    const requirements = {
      scheme: "exact",
      network: USDC[config.x402.network].network,
      amount,
      asset: USDC[config.x402.network].asset,
      payTo: config.x402.payTo,
      maxTimeoutSeconds: 60,
      extra: {
        name: USDC[config.x402.network].name,
        version: USDC[config.x402.network].version,
        assetTransferMethod: "eip3009",
      },
    };
    const facilitator =
      input.x402Facilitator ??
      httpFacilitator(
        config.x402.facilitatorUrl,
        config.x402.facilitator === "cdp" && process.env.CDP_API_KEY_ID && process.env.CDP_API_KEY_SECRET
          ? cdpFacilitatorAuth(process.env.CDP_API_KEY_ID, process.env.CDP_API_KEY_SECRET, config.x402.facilitatorUrl)
          : undefined,
      );
    const discoveryPayload = (payload: unknown): unknown => {
      if (!payload || typeof payload !== "object") return payload;
      const record = payload as Record<string, unknown>;
      return {
        ...record,
        resource: {
          url: `${origin}/v1/verify`,
          description,
          mimeType: "application/json",
          serviceName: "Agent Assurance",
          tags: ["x402", "x402 preflight", "x402 endpoint check", "L402", "signed report"],
          iconUrl: `${origin}/icon.png`,
        },
        extensions: bazaarExtension(description),
      };
    };
    let settledOk = Boolean(existingSettled);
    let keepClaim = false;
    try {
      if (!existingSettled) {
        const verified = payload ? await facilitator.verify(discoveryPayload(payload), requirements) : { isValid: false };
        if (verified.bazaarStatus) request.log.info({ bazaar: verified.bazaarStatus }, "EXTENSION-RESPONSES bazaar status");
        const verifyDecline = terminalDecline(verified.invalidReason);
        if (verifyDecline) {
          reply.code(TERMINAL_DECLINES[verifyDecline]).send({
            error: verifyDecline,
            charged: false,
            delivered: false,
          });
          return false;
        }
        if (!verified.isValid) {
          reply.code(402).header("PAYMENT-REQUIRED", header).send({ error: verified.invalidReason ?? "payment invalid", x402Version: 2, charged: false });
          return false;
        }
      }
      let settled = existingSettled
        ? { success: true, transaction: existingSettled.transaction ?? undefined, payer: existingSettled.payer ?? undefined }
        : pending
          ? await facilitator.settle(discoveryPayload(payload), requirements)
          : await facilitator.settle(discoveryPayload(payload), requirements);
      if (settled.bazaarStatus) {
        request.log.info(
          { bazaar: settled.bazaarStatus, rejectedReason: settled.bazaarRejectedReason ?? null },
          "EXTENSION-RESPONSES bazaar status",
        );
      }
      if (!settled.success && settled.errorReason === "settlement_pending") {
        settled = await facilitator.settle(discoveryPayload(payload), requirements);
      }
      if (!settled.success && settled.errorReason === "settlement_pending") {
        const receipt = settled.transaction && input.x402ReceiptLookup
          ? await input.x402ReceiptLookup(settled.network ?? USDC[config.x402.network].network, settled.transaction)
          : "pending";
        if (receipt === "confirmed") {
          settled = { ...settled, success: true };
        } else if (receipt === "failed") {
          settled = { ...settled, success: false, errorReason: "settle_exact_failed_onchain" };
        } else {
          await input.store.savePendingSettlement({
            nonce: inspected.nonce,
            transaction: settled.transaction ?? pending?.transaction ?? null,
            network: settled.network ?? USDC[config.x402.network].network,
            payloadJson: JSON.stringify(payload),
            requirementsJson: JSON.stringify(requirements),
            requestHash: resourcePath,
            payer,
            createdAt: now().toISOString(),
            delivered: false,
          });
          keepClaim = true;
          reply.code(202).send({
            error: "settlement_pending",
            settlement: "pending",
            charged: false,
            delivered: false,
            retry_payment: false,
            transaction: settled.transaction ?? pending?.transaction ?? null,
          });
          return false;
        }
      }
      const settleDecline = terminalDecline(settled.errorReason);
      if (!settled.success && settleDecline) {
        reply.code(TERMINAL_DECLINES[settleDecline]).send({
          error: settleDecline,
          charged: false,
          delivered: false,
        });
        return false;
      }
      if (!settled.success) {
        settlementFailures += 1;
        if (settlementFailures >= config.x402.settlementFailureLimit) {
          await tripPause("repeated_settlement_failures");
        }
        reply.code(402).header("PAYMENT-REQUIRED", header).send({
          error: settled.errorReason ?? "settlement failed",
          x402Version: 2,
          charged: false,
          settlement: "failed",
        });
        return false;
      }
      settlementFailures = 0;
      const recorded = await input.store.recordSettledPayment({
        nonce: inspected.nonce,
        payer: settled.payer ?? payer,
        day,
        month,
        amountAtomic: amount,
        transaction: settled.transaction ?? null,
        delivered: false,
        bucket: paymentBucket(request),
        createdAt: now().toISOString(),
      });
      if (recorded === "duplicate" && existingSettled?.delivered) {
        await tripPause("double_charge");
        reply.code(409).send({ error: "payment proof already used", charged: false });
        return false;
      }
      if (recorded === "duplicate" && !existingSettled) {
        await tripPause("double_charge");
        reply.code(503).send({ error: "Duplicate settlement detected. Payments are paused.", charged: false });
        return false;
      }
      settledOk = true;
      return true;
    } catch {
      settlementFailures += 1;
      if (settlementFailures >= config.x402.settlementFailureLimit) {
        await tripPause("repeated_settlement_failures");
      }
      reply.code(503).send({
        error: "Facilitator unavailable or settlement outcome unclear. No report was returned.",
        charged: settledOk,
        settlement: settledOk ? "settled" : "unknown",
      });
      return false;
    } finally {
      if (!keepClaim) finishNonce(inspected.nonce, settledOk, now().getTime());
      else finishNonce(inspected.nonce, false, now().getTime());
    }
  }

  async function funnelSnapshot(): Promise<Record<string, unknown>> {
    const daily = (await input.store.listFunnelDays()).flatMap((row) => {
      if (row.bucket !== "commercial" && row.bucket !== "internal" && row.bucket !== "test" && row.bucket !== "internal_owner_test") return [];
      return [{ ...row, bucket: row.bucket } satisfies FunnelDayRow];
    });
    const payerDays = (await input.store.listPayerDays()).flatMap((row) => {
      if (row.bucket !== "commercial" && row.bucket !== "internal" && row.bucket !== "test" && row.bucket !== "internal_owner_test") return [];
      return [{ ...row, bucket: row.bucket } satisfies PayerDayRow];
    });
    const snapshot = funnel.snapshot({
      persistedDaily: input.store.trafficPersisted(),
      callCostUsd: config.funnelCallCostUsd,
      facilitatorFeeBps: config.funnelFacilitatorFeeBps,
      daily,
      payerDays,
    });
    const discoveryDaily = (await input.store.listTrafficDays())
      .filter((row) => row.pathGroup === "discovery")
      .map((row) => ({
        day: row.day,
        class: row.trafficClass,
        bot: row.uaToken,
        path_group: row.pathGroup,
        count: row.count,
      }));
    return {
      ...snapshot,
      discovery_daily: discoveryDaily,
      net_revenue: {
        available: false,
        value: null,
        reason: "Net revenue is unavailable because call costs and facilitator fees are not known. It is not estimated.",
      },
    };
  }

  app.get("/v1/monitoring", async () => ({
    experiment: "monitoring",
    running: false,
    price_sats_per_month: config.prices.monitoringSatsPerMonth,
    detail: "No monitor is running in this build. The price is an experiment record, not an active subscription.",
  }));

  app.post("/v1/contributions", async () => ({
    accepted: false,
    voluntary: true,
    detail: "This build does not accept a voluntary payment. A tip would not change a report, a score, or access.",
  }));

  app.post("/v1/compatibility", limit(config), async (request) => {
    const body = parseBody(urlBody, request.body);
    assertPublicHttpUrl(body.url);
    const report = await preflightReport(fetcher, body.url, now(), { method: body.method, json: body.json });
    await recordUse(request, {
      experiment: "merchant_compatibility",
      amountMsat: 0,
      simulated: false,
      requestHash: hashRequestBody(body),
      paymentHash: null,
      cached: false,
    });
    return {
      ...report,
      report_type: "agent-tavern.compatibility.v1",
      experiment_record: true,
      not_a_certification: true,
      disclaimer: "An experiment record of observable request properties. It is not a compatibility certificate and it does not say the operator is trustworthy.",
    };
  });

  const mcpRoute = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await mcp.handle(request, reply);
  };
  app.post("/mcp", limit(config), mcpRoute);
  app.get("/mcp", limit(config), mcpRoute);
  app.delete("/mcp", limit(config), mcpRoute);

  return app;
}

function limit(config: AppConfig, max = config.scanRateLimitMax): { config?: { rateLimit: { max: number; timeWindow: number } } } {
  if (!config.rateLimitEnabled) return {};
  return { config: { rateLimit: { max, timeWindow: config.scanRateLimitWindowMs } } };
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ");
    const mentionsUrl = parsed.error.issues.some((issue) => issue.path.includes("url") || issue.path.includes("catalog_url"));
    throw new HttpError(400, "Invalid request", mentionsUrl && !detail.includes("https://") ? `${detail}. ${PUBLIC_URL_HINT}` : detail);
  }
  return parsed.data;
}

function parseParams(params: unknown): { runId: string } {
  const parsed = z.object({ runId: z.string().min(1).max(80) }).safeParse(params);
  if (!parsed.success) throw new HttpError(400, "Invalid request", "run_id is missing.");
  return parsed.data;
}

async function scenarioReply(
  services: LabServices,
  config: AppConfig,
  runtime: Runtime,
  request: FastifyRequest,
  reply: FastifyReply,
  step: "initial" | "reuse",
): Promise<FastifyReply> {
  const params = z.object({ runId: z.string().min(1), scenario: z.string() }).parse(request.params);
  if (!isScenarioId(params.scenario)) throw new HttpError(404, "Unknown scenario", "That scenario id is not part of the lab.");
  const base = currentBase(request, runtime, config);
  const primary = `${base}/v1/lab/runs/${params.runId}/s/${params.scenario}`;
  const requestUrl = step === "reuse" ? `${primary}/reuse` : primary;
  const result = await handleScenario(services, {
    runId: params.runId,
    scenario: params.scenario,
    step,
    requestUrl,
    baseUrl: base,
    authorization: headerString(request.headers.authorization),
    paymentSignature: headerString(request.headers["payment-signature"]),
  });
  reply.code(result.status);
  for (const [key, value] of Object.entries(result.headers)) reply.header(key, value);
  return reply.send(result.body);
}

async function takePayment(
  provider: PaymentProvider,
  services: LabServices,
  config: AppConfig,
  runtime: Runtime,
  request: FastifyRequest,
  reply: FastifyReply,
  service: string,
  amountSats: number,
  body: unknown,
): Promise<{ paymentHash: string; amountMsat: number } | null> {
  if (config.paymentsDisabled) {
    throw new HttpError(503, "Payments disabled", "PAYMENTS_DISABLED is set. Paid routes are off. Free routes stay available.");
  }
  if (config.paymentProvider === "btcpay" || config.paymentProvider === "phoenixd") {
    throw new HttpError(
      503,
      "Payment provider disabled",
      `PAYMENT_PROVIDER=${config.paymentProvider} is still a stub. Paid checks run on mock, or on NWC when PAYMENT_PROVIDER=nwc and REAL_PAYMENTS_ENABLED=true.`,
    );
  }
  const base = currentBase(request, runtime, config);
  const requestHash = hashRequestBody(body);
  const presented =
    parseAuthorizationHeader(headerString(request.headers.authorization)) ??
    parsePaymentSignatureHeader(headerString(request.headers["payment-signature"]));
  const simulated = provider.id !== "nwc";
  if (!presented) {
    const invoice = await provider.createInvoice({
      service,
      amountMsat: satsToMsat(amountSats),
      requestHash,
      baseUrl: base,
      description: simulated ? `Agent Payment Assurance ${service} (lnmock1 test invoice)` : `Agent Payment Assurance ${service}`,
    });
    const challenge = challengeResponse(invoice, base, null, {
      simulated,
      ...(provider instanceof NwcProvider ? { payTo: provider.info.pubkey } : {}),
    });
    reply.code(challenge.status);
    for (const [key, value] of Object.entries(challenge.headers)) reply.header(key, value);
    await reply.send(challenge.body);
    return null;
  }
  const invoice = await verifyPresentedForService(services, presented, { service, requestHash });
  return { paymentHash: invoice.paymentHash, amountMsat: invoice.amountMsat };
}

function currentBase(_request: FastifyRequest | null, runtime: Runtime, config: AppConfig): string {
  if (runtime.publicBaseUrl) return runtime.publicBaseUrl.replace(/\/$/, "");
  if (config.publicBaseUrl) return config.publicBaseUrl.replace(/\/$/, "");
  return "";
}

function headerString(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function statusOf(error: unknown): number {
  if (typeof error === "object" && error && "statusCode" in error && typeof error.statusCode === "number") {
    return error.statusCode;
  }
  return 500;
}

function discoveryAllowed(method: string, url: string): boolean {
  const path = url.split("?")[0] ?? url;
  if (
    method === "GET" &&
    (path === "/" ||
      path === "/icon.png" ||
      path === "/llms.txt" ||
      path === "/skill.md" ||
      path === "/openapi.json" ||
      path === "/robots.txt" ||
      path === "/mcp/server-card" ||
      path === "/.well-known/mcp.json" ||
      path === "/.well-known/mcp/server-card.json" ||
      path === "/pricing.json" ||
      path === "/dashboard" ||
      path === "/api/v1/discover")
  ) {
    return true;
  }
  if (method === "GET" && (path === "/status" || path === "/health" || path === "/v1/signing-key" || path === "/.well-known/jwks.json")) {
    return true;
  }
  if (method === "GET" && path === "/v1/wallet/readiness") return true;
  if (method === "GET" && path === "/v1/lab/scenarios") return true;
  if (method === "POST" && path === "/v1/reports/verify") return true;
  if (method === "GET" && /^\/v1\/lab\/runs\/[^/]+\/report$/.test(path)) return true;
  return false;
}

function jsonOverview(config: AppConfig): Record<string, unknown> {
  return {
    name: "Agent Assurance",
    version: APP_VERSION,
    tagline: "Check whether an API or tool result can be trusted before your agent acts on it.",
    simulated_funds: !realPaymentsActive(config),
    real_funds: realPaymentsActive(config),
    docs: { openapi: "/openapi.json", llms: "/llms.txt", signing_key: "/v1/signing-key", mcp: "/mcp" },
    prices_sats: config.prices,
  };
}

function statusBody(config: AppConfig, adapters: DisabledPaymentAdapter[], nwcInfo?: NwcWalletInfo): Record<string, unknown> {
  const real = realPaymentsActive(config);
  return {
    service: "agent-payment-assurance",
    version: APP_VERSION,
    lab_disabled: config.labDisabled,
    payments_disabled: config.paymentsDisabled,
    docs_base: publicHttpsBase(config),
    signing_key_source: config.keySource,
    payments: {
      configured_provider: config.paymentProvider,
      real_payments_enabled: config.realPaymentsEnabled,
      real_payments: real,
      lab_provider: "mock",
      paid_endpoints: real ? "nwc" : config.paymentProvider === "mock" || config.paymentProvider === "nwc" ? "mock" : "unavailable",
      real_funds: real,
      nwc: real
        ? { receive_only: true, methods: nwcInfo?.methods ?? [], network: nwcInfo?.network ?? "" }
        : { enabled: false },
      adapters: {
        mock: real ? "standby" : "enabled",
        nwc: real ? "receive_only" : "disabled",
        btcpay: "stub_disabled",
        phoenixd: "stub_disabled",
      },
    },
    adapter_ids: adapters.map((adapter) => adapter.id),
    extensions: EXTENSIONS,
  };
}

function keyBody(publicKey: Uint8Array, kid: string): Record<string, unknown> {
  return {
    kid,
    alg: "Ed25519",
    canonicalization: "RFC8785",
    public_key_hex: publicKeyHex(publicKey),
    jwk: publicJwk(publicKey, kid),
    purpose: "Signs lab reports. This is not a Bitcoin or Lightning key.",
  };
}
