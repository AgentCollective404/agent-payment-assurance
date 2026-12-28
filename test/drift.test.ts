import { describe, expect, it } from "vitest";
import { buildApp } from "../src/build-app.js";
import { createTestConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import { encodeMockInvoice } from "../src/payments/invoice.js";
import type { ChallengeFetcher, FetchedChallenge } from "../src/scan/fetch.js";

const LIVE = "https://merchant.example/paid";
const WELL_KNOWN = "https://merchant.example/.well-known/x402";

function paymentRequired(amount: string, network = "base", asset = "USDC"): string {
  return Buffer.from(
    JSON.stringify({
      x402Version: 1,
      accepts: [{ scheme: "exact", network, asset, maxAmountRequired: amount, payTo: "0xabc" }],
    }),
  ).toString("base64");
}

function fetched(url: string, overrides: Partial<FetchedChallenge> = {}): FetchedChallenge {
  return {
    url,
    finalUrl: url,
    status: 402,
    headers: {},
    body: "",
    truncated: false,
    latencyMs: 1,
    tls: { used: true, certificate_valid: true, valid_to: null, valid_from: null, error: null },
    ...overrides,
  };
}

async function driftApp(fetcher: ChallengeFetcher) {
  const config = createTestConfig({ publicBaseUrl: "http://127.0.0.1:8787" });
  const store = createMemoryStore();
  const app = await buildApp({
    config,
    store,
    runtime: { publicBaseUrl: config.publicBaseUrl },
    fetcher,
  });
  return {
    app,
    close: async () => {
      await app.close();
      await store.close();
    },
  };
}

describe("catalog drift", () => {
  it("reports a match and a price mismatch against caller expectations", async () => {
    const harness = await driftApp(async (url) => {
      expect(url).toBe(LIVE);
      return fetched(url, { headers: { "payment-required": paymentRequired("10000") } });
    });
    const match = await harness.app.inject({
      method: "POST",
      url: "/v1/drift",
      payload: { url: LIVE, expected_amount: "10000", expected_network: "eip155:8453", expected_asset: "usdc" },
    });
    expect(match.statusCode).toBe(200);
    expect(match.json()).toMatchObject({
      report_type: "agent-tavern.drift.v1",
      price_msat: 0,
      charged: false,
      declared_source: "caller",
      drift_detected: false,
      live: { amount: "10000", network: "base", asset: "USDC", offers_count: 1 },
      operator_decides: true,
    });

    const mismatch = await harness.app.inject({
      method: "POST",
      url: "/v1/drift",
      payload: { url: LIVE, expected_amount: 20000, expected_network: "base", expected_asset: "USDC" },
    });
    expect(mismatch.json().drift_detected).toBe(true);
    expect(mismatch.json().mismatches).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "amount", declared: "20000", live: "10000", severity: "high" })]),
    );
    await harness.close();
  });

  it("reads a declared well-known manifest and ignores a missing one", async () => {
    const withManifest = await driftApp(async (url) => {
      if (url === LIVE) return fetched(url, { headers: { "payment-required": paymentRequired("10000") } });
      if (url === WELL_KNOWN) {
        return fetched(url, {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            resources: [{ url: LIVE, accepts: [{ network: "base", asset: "USDC", maxAmountRequired: "10000" }] }],
          }),
        });
      }
      throw new Error(`unexpected ${url}`);
    });
    const matched = await withManifest.app.inject({ method: "POST", url: "/v1/drift", payload: { url: LIVE } });
    expect(matched.json().declared_source).toBe("well_known_x402");
    expect(matched.json().drift_detected).toBe(false);
    expect(matched.json().declared.amount).toBe("10000");
    await withManifest.close();

    const missing = await driftApp(async (url) => {
      if (url === LIVE) return fetched(url, { headers: { "payment-required": paymentRequired("10000") } });
      return fetched(url, { status: 404, body: "missing" });
    });
    const absent = await missing.app.inject({ method: "POST", url: "/v1/drift", payload: { url: LIVE } });
    expect(absent.statusCode).toBe(200);
    expect(absent.json().declared_source).toBe("none");
    expect(absent.json().live.amount).toBe("10000");
    await missing.close();
  });

  it("compares an L402 invoice amount and rejects a private URL", async () => {
    const invoice = encodeMockInvoice({
      v: 1,
      h: "ab".repeat(32),
      amt: 21000,
      exp: 2_000_000_000,
      net: "mock:lightning",
      cur: "BTC",
      desc: "drift fixture",
    });
    const harness = await driftApp(async (url) =>
      fetched(url, { headers: { "www-authenticate": `L402 macaroon="m", invoice="${invoice}"` } }),
    );
    const response = await harness.app.inject({
      method: "POST",
      url: "/v1/drift",
      payload: { url: LIVE, expected_amount: "21000", expected_network: "mock:lightning", expected_asset: "BTC" },
    });
    expect(response.json().protocols).toContain("L402");
    expect(response.json().drift_detected).toBe(false);
    const blocked = await harness.app.inject({
      method: "POST",
      url: "/v1/drift",
      payload: { url: "http://127.0.0.1/paid", expected_amount: "1" },
    });
    expect(blocked.statusCode).toBe(400);
    await harness.close();
  });

  it("counts drift checks separately and excludes internal callers", async () => {
    const harness = await driftApp(async (url) => fetched(url, { headers: { "payment-required": paymentRequired("10000") } }));
    await harness.app.inject({
      method: "POST",
      url: "/v1/drift",
      payload: { url: LIVE, expected_amount: "10000" },
    });
    await harness.app.inject({
      method: "POST",
      url: "/v1/drift",
      headers: { "x-tavern-internal": "true" },
      payload: { url: LIVE, expected_amount: "10000" },
    });
    const experiments = await harness.app.inject({ method: "GET", url: "/v1/experiments" });
    expect(experiments.json().free_usage.drift).toBe(1);
    expect(experiments.json().totals.external_settled_count).toBe(0);
    await harness.close();
  });

  it("exposes check_catalog_drift through MCP", async () => {
    const harness = await driftApp(async (url) => fetched(url, { headers: { "payment-required": paymentRequired("10000") } }));
    const init = await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers: { accept: "application/json, text/event-stream" },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "vitest", version: "0" } },
      },
    });
    const session = String(init.headers["mcp-session-id"]);
    const called = await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        accept: "application/json, text/event-stream",
        "mcp-session-id": session,
        "mcp-protocol-version": "2025-11-25",
      },
      payload: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "check_catalog_drift", arguments: { url: LIVE, expected_amount: "10000" } },
      },
    });
    expect(called.statusCode).toBe(200);
    const parsed = called.body.includes("data:") ? JSON.parse(called.body.split("data:").at(-1) ?? "{}") : JSON.parse(called.body);
    const text = parsed.result?.content?.[0]?.text ?? "";
    const report = JSON.parse(text) as { drift_detected: boolean; report_type: string };
    expect(report.report_type).toBe("agent-tavern.drift.v1");
    expect(report.drift_detected).toBe(false);
    await harness.close();
  });
});
