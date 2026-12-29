import { describe, expect, it } from "vitest";
import { buildApp } from "../src/build-app.js";
import { runCli } from "../cli/src/main.js";
import { createTestConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import { publicHttpsBase, resolvePublicBaseUrl } from "../src/public-url.js";
import { openApiDocument } from "../src/openapi.js";
import { smokePublic } from "../src/smoke.js";
import { testApp } from "./helpers.js";
import type { FetchedChallenge } from "../src/scan/fetch.js";

describe("public docs base", () => {
  it("drops localhost and plain HTTP", () => {
    expect(publicHttpsBase({ publicBaseUrl: "http://127.0.0.1:8787" })).toBeNull();
    expect(publicHttpsBase({ publicBaseUrl: "https://localhost/lab" })).toBeNull();
    expect(publicHttpsBase({ publicBaseUrl: "https://tavern.example" })).toBe("https://tavern.example");
    expect(resolvePublicBaseUrl(undefined, "test")).toBeNull();
    expect(resolvePublicBaseUrl(undefined, "production")).toBe("https://agent-payment-assurance.apps.grok.bot");
    expect(resolvePublicBaseUrl("https://other.example", "production")).toBe("https://other.example");
    const doc = JSON.stringify(openApiDocument(createTestConfig({ publicBaseUrl: "http://127.0.0.1:8787" })));
    expect(doc).not.toContain("127.0.0.1");
    expect(doc).not.toContain("localhost");
  });
});

describe("payment gate", () => {
  it("serves a free preflight and caches a paid verification", async () => {
    const config = createTestConfig({ publicBaseUrl: "http://127.0.0.1:8787" });
    const store = createMemoryStore();
    const fetched: FetchedChallenge = {
      url: "https://example.com/paid",
      finalUrl: "https://example.com/paid",
      status: 402,
      headers: { "www-authenticate": 'L402 version="0", macaroon="m.s", invoice="not-an-invoice"' },
      body: "",
      truncated: false,
      latencyMs: 1,
      tls: { used: true, certificate_valid: true, valid_to: null, valid_from: null, error: null },
    };
    const app = await buildApp({
      config,
      store,
      runtime: { publicBaseUrl: config.publicBaseUrl },
      fetcher: async () => fetched,
    });
    const preflight = await app.inject({ method: "POST", url: "/v1/vet", payload: { url: "https://example.com/paid" } });
    expect(preflight.statusCode).toBe(200);
    expect(preflight.json().report_type).toBe("agent-tavern.preflight.v1");
    expect(preflight.json().price_msat).toBe(0);
    const challenge = await app.inject({ method: "POST", url: "/v1/verify", payload: { url: "https://example.com/paid" } });
    expect(challenge.statusCode).toBe(402);
    const paid = await app.inject({ method: "POST", url: "/v1/mock/pay", payload: { invoice: challenge.json().l402.invoice } });
    const first = await app.inject({
      method: "POST",
      url: "/v1/verify",
      payload: { url: "https://example.com/paid" },
      headers: { authorization: `L402 ${challenge.json().l402.macaroon}:${paid.json().preimage}` },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().charged).toBe(true);
    expect(first.json().report.report_type).toBe("agent-tavern.verification.v1");
    expect(first.json().report.disclaimer).toContain("not a certification");
    const unpaidRepeat = await app.inject({ method: "POST", url: "/v1/verify", payload: { url: "https://example.com/paid" } });
    expect(unpaidRepeat.statusCode).toBe(402);
    expect(unpaidRepeat.json().report).toBeUndefined();
    expect(unpaidRepeat.body).not.toContain("agent-tavern.verification.v1");
    const challengeAgain = unpaidRepeat.json().l402;
    const paidAgain = await app.inject({ method: "POST", url: "/v1/mock/pay", payload: { invoice: challengeAgain.invoice } });
    const second = await app.inject({
      method: "POST",
      url: "/v1/verify",
      payload: { url: "https://example.com/paid" },
      headers: { authorization: `L402 ${challengeAgain.macaroon}:${paidAgain.json().preimage}` },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().cached).toBe(true);
    expect(second.json().charged).toBe(true);
    const totals = await app.inject({ method: "GET", url: "/v1/experiments" });
    expect(totals.json().totals.external_settled_msat).toBe(0);
    expect(totals.json().totals.simulated_excluded_msat).toBeGreaterThan(0);
    await app.close();
    await store.close();
  });

  it("does not return a cached regression report before payment", async () => {
    const harness = await testApp();
    const created = await harness.app.inject({
      method: "POST",
      url: "/v1/lab/runs",
      payload: { spend_limit_msat: 100_000, accepted_networks: ["mock:lightning"] },
    });
    expect(created.statusCode).toBe(201);
    const runId = created.json().run_id as string;
    const finished = await harness.app.inject({ method: "POST", url: `/v1/lab/runs/${runId}/finish` });
    expect(finished.statusCode).toBe(200);

    const challenge = await harness.app.inject({ method: "POST", url: "/v1/regression", payload: { run_id: runId } });
    expect(challenge.statusCode).toBe(402);
    const paid = await harness.app.inject({ method: "POST", url: "/v1/mock/pay", payload: { invoice: challenge.json().l402.invoice } });
    const first = await harness.app.inject({
      method: "POST",
      url: "/v1/regression",
      payload: { run_id: runId },
      headers: { authorization: `L402 ${challenge.json().l402.macaroon}:${paid.json().preimage}` },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().report.report_type).toBe("agent-tavern.regression.v1");

    const unpaidRepeat = await harness.app.inject({ method: "POST", url: "/v1/regression", payload: { run_id: runId } });
    expect(unpaidRepeat.statusCode).toBe(402);
    expect(unpaidRepeat.json().report).toBeUndefined();
    expect(unpaidRepeat.body).not.toContain("agent-tavern.regression.v1");
    await harness.close();
  });

  it("stops paid routes when PAYMENTS_DISABLED is set", async () => {
    const harness = await testApp({ paymentsDisabled: true });
    const paid = await harness.app.inject({ method: "POST", url: "/v1/live-test", payload: {} });
    expect(paid.statusCode).toBe(503);
    const monitor = await harness.app.inject({ method: "GET", url: "/v1/monitoring" });
    expect(monitor.json().running).toBe(false);
    await harness.close();
  });
});

describe("wallet doctor", () => {
  it("does not spend and refuses a wallet secret", async () => {
    const lines: string[] = [];
    const io = { log: (line: string) => lines.push(line), err: () => undefined, fetch };
    expect(await runCli(["doctor", "--json"], {}, io)).toBe(0);
    expect(JSON.parse(lines[0] ?? "{}").spends).toBe(false);
    expect(await runCli(["doctor"], { WALLET_SEED: "nope" }, io)).toBe(3);
    expect(await runCli(["test", "--live"], { TAVERN_URL: "http://127.0.0.1" }, io)).toBe(2);
  });
});

describe("public smoke", () => {
  it("exercises discovery, prices, and all ten scenarios", async () => {
    const config = createTestConfig({ host: "127.0.0.1", logLevel: "silent", publicBaseUrl: null });
    const store = createMemoryStore();
    const runtime = { publicBaseUrl: null as string | null };
    const app = await buildApp({ config, store, runtime });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    runtime.publicBaseUrl = address;
    const result = await smokePublic(address);
    expect(result.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.detail}`)).toEqual([]);
    await app.close();
    await store.close();
  });
});
