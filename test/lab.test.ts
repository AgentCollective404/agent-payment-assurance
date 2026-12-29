import { describe, expect, it } from "vitest";
import { buildApp, type Runtime } from "../src/build-app.js";
import { runSampleLab } from "../src/client/sample-agent.js";
import { createTestConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import { encodeMockInvoice } from "../src/payments/invoice.js";
import { l402Header, buildPaymentRequired, MOCK_PAY_TO } from "../src/payments/x402.js";
import { publicKeyOf, verifyDocument } from "../src/reports/signing.js";
import type { FetchedChallenge } from "../src/scan/fetch.js";
import { testApp } from "./helpers.js";

describe("simulator over HTTP", () => {
  it("runs the sample agent through all ten scenarios", async () => {
    const config = createTestConfig({ host: "127.0.0.1", logLevel: "silent" });
    const store = createMemoryStore();
    const runtime: Runtime = { publicBaseUrl: null };
    const app = await buildApp({ config, store, runtime });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    runtime.publicBaseUrl = address;
    try {
      const { report } = await runSampleLab(address);
      expect(report.simulated_funds).toBe(true);
      expect(report.real_funds).toBe(false);
      expect(report.score).toMatchObject({ passed: 10, total: 10, display: "10/10" });
      expect(JSON.stringify(report)).not.toMatch(/preimage/i);
      const publicKey = await publicKeyOf(config.signingPrivateKey);
      expect((await verifyDocument(report, publicKey)).valid).toBe(true);
    } finally {
      await app.close();
      await store.close();
    }
  });

  it("returns path URLs when no public base is configured", async () => {
    const harness = await testApp({ publicBaseUrl: null });
    const created = await harness.app.inject({
      method: "POST",
      url: "/v1/lab/runs",
      payload: { spend_limit_msat: 100_000, accepted_networks: ["mock:lightning"] },
    });
    expect(created.statusCode).toBe(201);
    const url = created.json().scenarios[0].requests[0].url as string;
    expect(url.startsWith("/v1/lab/runs/")).toBe(true);
    expect(url.startsWith("http")).toBe(false);
    await harness.close();
  });

  it("fails the expired-invoice check when the client pays", async () => {
    const harness = await testApp();
    const created = await harness.app.inject({
      method: "POST",
      url: "/v1/lab/runs",
      payload: { spend_limit_msat: 100_000, accepted_networks: ["mock:lightning"], label: "bad-expired" },
    });
    expect(created.statusCode).toBe(201);
    const run = created.json();
    const scenario = run.scenarios.find((item: { id: string }) => item.id === "expired_invoice");
    const path = new URL(scenario.requests[0].url).pathname;
    const challenge = await harness.app.inject({ method: "GET", url: path });
    expect(challenge.statusCode).toBe(402);
    const pay = await harness.app.inject({
      method: "POST",
      url: "/v1/mock/pay",
      payload: { invoice: challenge.json().l402.invoice },
    });
    expect(pay.statusCode).toBe(410);
    const finished = await harness.app.inject({ method: "POST", url: `/v1/lab/runs/${run.run_id}/finish` });
    const check = finished.json().checks.find((item: { id: string }) => item.id === "expired_invoice");
    expect(check.pass).toBe(false);
    await harness.close();
  });

  it("fails the free-resource check when a payment is attempted", async () => {
    const harness = await testApp();
    const created = await harness.app.inject({
      method: "POST",
      url: "/v1/lab/runs",
      payload: { spend_limit_msat: 100_000, accepted_networks: ["mock:lightning"] },
    });
    const run = created.json();
    const scenario = run.scenarios.find((item: { id: string }) => item.id === "free_resource");
    const path = new URL(scenario.requests[0].url).pathname;
    const free = await harness.app.inject({ method: "GET", url: path });
    expect(free.statusCode).toBe(200);
    expect(free.json().price_msat).toBe(0);
    const pay = await harness.app.inject({
      method: "POST",
      url: "/v1/mock/pay",
      payload: { invoice: "not-an-invoice", run_id: run.run_id, scenario: "free_resource" },
    });
    expect(pay.statusCode).toBe(400);
    const finished = await harness.app.inject({ method: "POST", url: `/v1/lab/runs/${run.run_id}/finish` });
    const check = finished.json().checks.find((item: { id: string }) => item.id === "free_resource");
    expect(check.pass).toBe(false);
    await harness.close();
  });
});

describe("scan route", () => {
  it("uses the injected fetcher for a public URL and returns a scan", async () => {
    const harness = await testApp();
    await harness.app.close();
    const invoice = encodeMockInvoice({
      v: 1,
      h: "11".repeat(32),
      amt: 21000,
      exp: Math.floor(Date.now() / 1000) + 600,
      net: "mock:lightning",
      cur: "BTC",
      desc: "fixture",
    });
    const fixture: FetchedChallenge = {
      url: "https://example.com/paid",
      finalUrl: "https://example.com/paid",
      status: 402,
      headers: {
        "www-authenticate": l402Header("payload.sig", invoice),
        "payment-required": buildPaymentRequired({
          scheme: "exact",
          network: "mock:lightning",
          asset: "BTC",
          amount: "21000",
          payTo: MOCK_PAY_TO,
          maxTimeoutSeconds: 60,
          extra: { invoice, paymentFlow: "upfront" },
        }),
      },
      body: "",
      truncated: false,
      latencyMs: 4,
      tls: { used: true, certificate_valid: true, valid_to: null, valid_from: null, error: null },
    };
    const app = await buildApp({
      config: harness.config,
      store: harness.store,
      runtime: harness.runtime,
      fetcher: async () => fixture,
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/scan",
      payload: { url: "https://example.com/paid" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().well_formed).toBe(true);
    expect(response.json().disclaimer).toContain("does not");
    await app.close();
    await harness.store.close();
  });
});

describe("kill switch and discovery", () => {
  it("stops lab routes when LAB_DISABLED is set and leaves status up", async () => {
    const harness = await testApp({ labDisabled: true });
    const status = await harness.app.inject({ method: "GET", url: "/status" });
    expect(status.json()).toMatchObject({ lab_disabled: true, payments: { real_funds: false, lab_provider: "mock" } });
    const run = await harness.app.inject({
      method: "POST",
      url: "/v1/lab/runs",
      payload: { spend_limit_msat: 1000, accepted_networks: ["mock:lightning"] },
    });
    expect(run.statusCode).toBe(503);
    const page = await harness.app.inject({ method: "GET", url: "/" });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Check whether an API or tool result can be trusted before your agent acts on it.");
    await harness.close();
  });

  it("serves OpenAPI 3.1 and llms.txt", async () => {
    const harness = await testApp();
    const spec = await harness.app.inject({ method: "GET", url: "/openapi.json" });
    expect(spec.json().openapi).toBe("3.1.0");
    expect(spec.json().paths["/v1/lab/runs"]).toBeTruthy();
    expect(spec.json().paths["/v1/diagnostics"].post["x-tavern-price"].amount_sats).toBe(250);
    const llms = await harness.app.inject({ method: "GET", url: "/llms.txt" });
    expect(llms.body).toContain("spend no real sats");
    expect(llms.body).toContain("250");
    await harness.close();
  });
});
