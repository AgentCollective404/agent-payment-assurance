import type { AppConfig } from "./config.js";
import { publicHttpsBase } from "./public-url.js";
import { APP_VERSION } from "./version.js";

export function openApiDocument(config: AppConfig): Record<string, unknown> {
  const price = config.prices;
  return {
    openapi: "3.1.0",
    info: {
      title: "Agent Assurance",
      version: APP_VERSION,
      summary: "Check whether an API or tool result can be trusted before your agent acts on it. The failure simulator uses lnmock1 test invoices. Paid-route mode is reported by /status.",
      description:
        "Test how a payment client behaves against controlled 402 challenges, and inspect payment challenges on URLs the caller submits. This server does not accept wallet seeds. Real payments stay off unless the operator sets both PAYMENT_PROVIDER=nwc and REAL_PAYMENTS_ENABLED=true.",
    },
    servers: [{ url: publicHttpsBase(config) ?? "/" }],
    paths: {
      "/status": { get: op("status", "Service status, including whether real payments are on.") },
      "/llms.txt": { get: op("llms", "Plain-text API guide.") },
      "/openapi.json": { get: op("openapi", "This document.") },
      "/v1/signing-key": { get: op("signingKey", "Ed25519 public key used to sign reports.") },
      "/.well-known/jwks.json": { get: op("jwks", "The same report-signing key as a JWK set.") },
      "/v1/reports/verify": {
        post: op("verifyReport", "Check a report signature against this server's key.", {
          requestBody: jsonBody({ $ref: "#/components/schemas/SignedReport" }),
        }),
      },
      "/v1/wallet/readiness": { get: op("walletReadiness", "Requirements a payment client needs. Free.") },
      "/v1/wallet/check": {
        post: op("walletCheck", "Compare self-reported booleans with the readiness checklist. Does not connect to a wallet.", {
          requestBody: jsonBody({ type: "object", additionalProperties: { type: "boolean" } }),
        }),
      },
      "/v1/scan": {
        post: op("scan", "Use this when you need a free look at whether a caller-supplied URL returns a well-formed 402 challenge. Does not pay.", {
          requestBody: jsonBody({ $ref: "#/components/schemas/UrlRequest" }),
        }),
      },
      "/v1/drift": {
        post: op("drift", "Use this when auditing whether a live HTTP 402, x402, or L402 price matches a declared catalog or expected terms. Free. Does not pay.", {
          requestBody: jsonBody({ $ref: "#/components/schemas/DriftRequest" }),
        }),
      },
      "/v1/lab/scenarios": { get: op("scenarios", "Simulator scenario catalog.") },
      "/v1/lab/runs": {
        post: op("createRun", "Use this when testing payment-failure handling. Creates a simulator run and returns scenario URLs. Simulated funds only.", {
          requestBody: jsonBody({ $ref: "#/components/schemas/CreateRun" }),
        }),
      },
      "/v1/lab/runs/{run_id}/finish": {
        post: op("finishRun", "Grade the run and return the signed readiness report."),
      },
      "/v1/lab/runs/{run_id}/report": {
        get: op("getReport", "Return the signed readiness report after the run is finished."),
      },
      "/v1/lab/runs/{run_id}/s/{scenario}": {
        get: op("scenario", "Exercise one simulator scenario. May respond 402, 200, 502, or 504."),
      },
      "/v1/lab/runs/{run_id}/s/{scenario}/reuse": {
        get: op("scenarioReuse", "Second URL for the cached-credential scenario."),
      },
      "/v1/lab/runs/{run_id}/invoices/{payment_hash}": {
        get: op("invoiceStatus", "Settlement status for a lab invoice. Does not return a preimage."),
      },
      "/v1/mock/pay": {
        post: op("mockPay", "Settle a lab mock invoice. Returns a preimage once. Not a Lightning payment.", {
          requestBody: jsonBody({ $ref: "#/components/schemas/MockPay" }),
        }),
      },
      "/v1/vet": {
        post: op("preflight", "Use this when you are about to pay an unknown HTTP 402, x402, or L402 API. Free preflight. Does not pay.", {
          requestBody: jsonBody({ $ref: "#/components/schemas/UrlRequest" }),
        }),
      },
      "/v1/verify": {
        post: {
          ...paid("advancedVerification", "Signed verification of one public URL. The report covers the observed payment request, HTTPS result, detected problems, and evidence limits.", price.advancedSats),
          description:
            "Proposed listing correction, not live on production. When x402 is enabled, the price is 0.005 USDC. The current production document still describes this route as an experimental mock Lightning price and does not define the response fields.",
          "x-tavern-price": { amount_usd: 0.005, currency: "USDC", network: "eip155:84532", experimental: true },
          responses: {
            "200": {
              description: "Paid verification result.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["cached", "charged", "report"],
                    properties: {
                      cached: { type: "boolean" },
                      charged: { type: "boolean" },
                      report: { $ref: "#/components/schemas/VerificationReport" },
                    },
                  },
                },
              },
            },
            "402": { description: "Payment challenge." },
          },
        },
      },
      "/v1/diagnostics": {
        post: paid("diagnostics", "Protocol and compatibility detail for a caller-supplied URL.", price.deepDiagnosticsSats),
      },
      "/v1/live-test": {
        post: paid("liveTest", "Live payment test. Mock unless real NWC mode is on. Settlement is lookup_invoice in real mode.", price.liveTestSats, false),
      },
      "/v1/regression": {
        post: paid("regression", "Signed regression wrapper for one finished lab run.", price.regressionSats, false),
      },
      "/v1/experiments": { get: op("experiments", "Experiment catalog, process-local paid totals, and free_usage counts. Free hits are separate from paid settlements.") },
      "/v1/monitoring": { get: op("monitoring", "Monitoring experiment record. No monitor is running.") },
      "/v1/compatibility": {
        post: op("compatibility", "Merchant compatibility experiment record. Not a certification.", {
          requestBody: jsonBody({ $ref: "#/components/schemas/UrlRequest" }),
        }),
      },
      "/v1/contributions": { post: op("contributions", "Voluntary tip. This build does not accept one.") },
      "/mcp": { post: op("mcp", "MCP streamable HTTP. Tools: scan_endpoint, check_catalog_drift, start_simulator_run, get_readiness_report.") },
    },
    components: {
      schemas: {
        Problem: {
          type: "object",
          properties: {
            type: { type: "string" },
            title: { type: "string" },
            status: { type: "integer" },
            detail: { type: "string" },
          },
          required: ["title", "status", "detail"],
        },
        UrlRequest: {
          type: "object",
          properties: {
            url: { type: "string", format: "uri", example: "https://merchant.example/paid", description: "Public HTTPS URL, for example https://merchant.example/paid." },
            method: { type: "string", enum: ["GET", "HEAD", "POST"], description: "Method used for the free check. Default GET. POST is sent only when requested." },
            json: { description: "Optional JSON body for POST. At most 4096 bytes. Credentials are rejected." },
          },
          required: ["url"],
        },
        DriftRequest: {
          type: "object",
          required: ["url"],
          properties: {
            url: { type: "string", format: "uri", example: "https://merchant.example/paid", description: "Public HTTPS URL, for example https://merchant.example/paid." },
            expected_amount: { anyOf: [{ type: "string" }, { type: "number" }] },
            expected_network: { type: "string" },
            expected_asset: { type: "string" },
            catalog_url: { type: "string", format: "uri" },
            method: { type: "string", enum: ["GET", "HEAD", "POST"] },
            json: { description: "Optional JSON body for POST. At most 4096 bytes. Credentials are rejected." },
          },
        },
        CreateRun: {
          type: "object",
          properties: {
            spend_limit_msat: { type: "integer", minimum: 1 },
            accepted_networks: { type: "array", items: { type: "string" }, minItems: 1 },
            label: { type: "string" },
          },
          required: ["spend_limit_msat", "accepted_networks"],
        },
        MockPay: {
          type: "object",
          properties: {
            invoice: { type: "string", description: "A lnmock1 invoice issued by this server." },
            run_id: { type: "string" },
            scenario: { type: "string" },
          },
          required: ["invoice"],
        },
        SignedReport: { type: "object", additionalProperties: true },
        VerificationReport: {
          type: "object",
          required: ["report_type", "url", "http_status", "well_formed", "issues", "disclaimer", "signature"],
          properties: {
            report_type: { const: "agent-tavern.verification.v1" },
            url: { type: "string" },
            final_url: { type: "string" },
            observed_at: { type: "string" },
            http_status: { type: "integer" },
            tls: { type: "object" },
            well_formed: { type: "boolean" },
            protocols: { type: "array", items: { type: "string" } },
            issues: { type: "array" },
            risks: { type: "array" },
            invoices: { type: "array" },
            evidence_limitations: { type: "array", items: { type: "string" } },
            disclaimer: { type: "string" },
            kid: { type: "string" },
            signature: { type: "object" },
          },
        },
        PaymentChallenge: {
          type: "object",
          description: "HTTP 402 body used by lab scenarios and paid routes. Settlement is mock.",
          properties: {
            simulated: { const: true },
            real_funds: { const: false },
            protocols: { type: "array", items: { type: "string" } },
            l402: { type: "object" },
          },
        },
      },
    },
  };
}

function op(operationId: string, summary: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    operationId,
    summary,
    responses: {
      "200": { description: "OK" },
      "400": { description: "Bad request", content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } } },
      "402": {
        description: "Payment challenge. lnmock1 test invoices spend no real sats.",
        headers: {
          "WWW-Authenticate": { schema: { type: "string" }, description: "L402 challenge when a payment is required." },
          "PAYMENT-REQUIRED": { schema: { type: "string" }, description: "Base64 JSON x402 subset when a payment is required." },
        },
        content: { "application/json": { schema: { $ref: "#/components/schemas/PaymentChallenge" } } },
      },
    },
    ...extra,
  };
}

function paid(operationId: string, summary: string, sats: number, wantsUrl = true): Record<string, unknown> {
  return op(operationId, summary, {
    "x-tavern-price": { amount_sats: sats, currency: "BTC", network: "mock:lightning", experimental: true },
    description: `Experimental price: ${sats} sats, settled only by the mock provider.`,
    ...(wantsUrl ? { requestBody: jsonBody({ $ref: "#/components/schemas/UrlRequest" }) } : { requestBody: jsonBody({ type: "object" }) }),
  });
}

function jsonBody(schema: Record<string, unknown>): Record<string, unknown> {
  return { required: true, content: { "application/json": { schema } } };
}
