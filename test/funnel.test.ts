import { describe, expect, it } from "vitest";
import { buildApp } from "../src/build-app.js";
import { createTestConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import type { FetchedChallenge } from "../src/scan/fetch.js";
import { testApp } from "./helpers.js";

function fetched(): FetchedChallenge {
  return {
    url: "https://example.com/paid",
    finalUrl: "https://example.com/paid",
    status: 402,
    headers: {},
    body: "",
    truncated: false,
    latencyMs: 1,
    tls: { used: true, certificate_valid: true, valid_to: null, valid_from: null, error: null },
  };
}

describe("agent funnel", () => {
  it("counts commercial discovery and keeps internal and test traffic separate", async () => {
    const harness = await testApp();
    await harness.app.inject({
      method: "GET",
      url: "/llms.txt",
      headers: { "user-agent": "Mozilla/5.0 (compatible; ClaudeBot/1.0)" },
    });
    await harness.app.inject({ method: "GET", url: "/pricing.json" });
    await harness.app.inject({
      method: "POST",
      url: "/v1/vet",
      headers: { "x-tavern-test": "true" },
      payload: { url: "http://127.0.0.1/" },
    });
    await harness.app.inject({
      method: "GET",
      url: "/skill.md",
      headers: { "x-tavern-internal": "true" },
    });

    const experiments = await harness.app.inject({ method: "GET", url: "/v1/experiments" });
    const funnel = experiments.json().funnel;
    expect(funnel.commercial.ai_crawler_visits).toBe(1);
    expect(funnel.commercial.tool_discovery).toBeGreaterThanOrEqual(1);
    expect(funnel.commercial.independent_discovery).toBeGreaterThanOrEqual(1);
    expect(funnel.commercial.pricing_requests).toBe(1);
    expect(funnel.test.free_executions.vet).toBe(1);
    expect(funnel.test.tool_selection.vet).toBe(1);
    expect(funnel.internal.tool_discovery).toBe(1);
    expect(funnel.internal.independent_discovery).toBe(1);
    expect(funnel.commercial.successful_executions).toBe(0);
    expect(funnel.commercial.net_profit_per_execution).toBeNull();
    expect(funnel.commercial.successful_payments.count).toBe(0);

    const pricing = await harness.app.inject({ method: "GET", url: "/pricing.json" });
    expect(pricing.statusCode).toBe(200);
    expect(pricing.json().real_payments_enabled).toBe(false);
    expect(pricing.json().routes.some((route: { path: string; billing: string }) => route.path === "/v1/vet" && route.billing === "free")).toBe(true);
    expect(pricing.json().routes.some((route: { path: string; live: boolean }) => route.path === "/v1/verify" && route.live === false)).toBe(true);

    const discover = await harness.app.inject({ method: "GET", url: "/api/v1/discover" });
    expect(discover.statusCode).toBe(200);
    expect(discover.json().links.mcp).toContain("/mcp");
    expect(discover.json().links.pricing).toContain("/pricing.json");

    const dashboard = await harness.app.inject({ method: "GET", url: "/dashboard" });
    expect(dashboard.statusCode).toBe(200);
    expect(dashboard.headers["content-type"]).toMatch(/text\/html/);
    expect(dashboard.body).toContain("Agent funnel");
    expect(dashboard.body).toContain("Real payments are off");
    await harness.close();
  });

  it("counts independent discovery, tool selection, successful executions, and hashed repeat clients", async () => {
    let day = "2026-12-28T12:00:00.000Z";
    const config = createTestConfig({ publicBaseUrl: "http://127.0.0.1:8787" });
    const store = createMemoryStore();
    const app = await buildApp({
      config,
      store,
      runtime: { publicBaseUrl: config.publicBaseUrl },
      fetcher: async () => fetched(),
      now: () => new Date(day),
    });
    const client = { "user-agent": "assurance-client/1.0", "x-tavern-client": "merchant-a" };

    await app.inject({ method: "GET", url: "/robots.txt", headers: client });
    await app.inject({ method: "GET", url: "/mcp/server-card", headers: client });
    const init = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { ...client, accept: "application/json, text/event-stream" },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "vitest", version: "0" } },
      },
    });
    const session = String(init.headers["mcp-session-id"]);
    await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        ...client,
        accept: "application/json, text/event-stream",
        "mcp-session-id": session,
        "mcp-protocol-version": "2025-11-25",
      },
      payload: { jsonrpc: "2.0", id: 2, method: "tools/list" },
    });
    await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        ...client,
        accept: "application/json, text/event-stream",
        "mcp-session-id": session,
        "mcp-protocol-version": "2025-11-25",
      },
      payload: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "scan_endpoint", arguments: { url: "https://example.com/paid" } } },
    });
    const first = await app.inject({
      method: "POST",
      url: "/v1/vet",
      headers: client,
      payload: { url: "https://example.com/paid" },
    });
    expect(first.statusCode).toBe(200);
    await app.inject({
      method: "POST",
      url: "/v1/drift",
      headers: client,
      payload: { url: "https://example.com/paid", expected_amount: "1" },
    });
    await app.inject({
      method: "POST",
      url: "/v1/vet",
      headers: { ...client, "x-tavern-internal": "true" },
      payload: { url: "https://example.com/paid" },
    });
    await app.inject({
      method: "POST",
      url: "/v1/vet",
      headers: { ...client, "x-tavern-test": "true" },
      payload: { url: "https://example.com/paid" },
    });

    day = "2026-12-29T12:00:00.000Z";
    await app.inject({
      method: "POST",
      url: "/v1/vet",
      headers: client,
      payload: { url: "https://example.com/paid" },
    });

    const experiments = await app.inject({ method: "GET", url: "/v1/experiments" });
    const funnel = experiments.json().funnel;
    expect(funnel.commercial.independent_discovery).toBeGreaterThanOrEqual(4);
    expect(funnel.commercial.tool_selection.vet).toBe(2);
    expect(funnel.commercial.tool_selection.drift).toBe(1);
    expect(funnel.commercial.tool_selection.mcp.scan_endpoint).toBe(1);
    expect(funnel.commercial.successful_executions).toBeGreaterThanOrEqual(4);
    expect(funnel.commercial.repeat_executions).toBe(1);
    expect(funnel.internal.tool_selection.vet).toBe(1);
    expect(funnel.test.tool_selection.vet).toBe(1);
    expect(funnel.internal.repeat_executions).toBe(0);
    expect(funnel.test.repeat_executions).toBe(0);
    const serialized = JSON.stringify(funnel);
    expect(serialized).not.toContain("merchant-a");
    expect(serialized).not.toContain("assurance-client/1.0");
    expect(serialized).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
    expect(funnel.repeat_executions_confirmed).toBe(false);
    expect(funnel.definitions_apply_from).toBe("2026-12-30");
    expect(funnel.net_revenue.available).toBe(false);
    expect(funnel.net_revenue.value).toBeNull();

    await app.close();
    await store.close();
  });

  it("uses the corrected discovery, simulator, and task definitions", async () => {
    const config = createTestConfig({ publicBaseUrl: "http://127.0.0.1:8787" });
    const store = createMemoryStore();
    const app = await buildApp({
      config,
      store,
      runtime: { publicBaseUrl: config.publicBaseUrl },
      fetcher: async () => fetched(),
    });
    const client = { "user-agent": "assurance-client/1.0" };

    await app.inject({ method: "GET", url: "/api/v1/discover", headers: client });
    await app.inject({ method: "GET", url: "/.well-known/does-not-exist", headers: client });
    await app.inject({ method: "GET", url: "/v1/lab/scenarios", headers: client });
    const vet = await app.inject({
      method: "POST",
      url: "/v1/vet",
      headers: client,
      payload: { url: "https://example.com/paid" },
    });
    expect(vet.statusCode).toBe(200);

    const init = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { ...client, accept: "application/json, text/event-stream" },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "vitest", version: "0" } },
      },
    });
    const session = String(init.headers["mcp-session-id"]);
    const failed = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        ...client,
        accept: "application/json, text/event-stream",
        "mcp-session-id": session,
        "mcp-protocol-version": "2025-11-25",
      },
      payload: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "scan_endpoint", arguments: { url: "http://127.0.0.1/" } },
      },
    });
    expect(failed.statusCode).toBe(200);
    expect(failed.body).toContain("isError");

    const experiments = await app.inject({ method: "GET", url: "/v1/experiments", headers: { "x-tavern-internal": "true" } });
    const funnel = experiments.json().funnel;
    expect(funnel.commercial.tool_discovery).toBe(funnel.commercial.independent_discovery);
    expect(funnel.commercial.discovery_pages["/api/v1/discover"]).toBe(1);
    expect(funnel.commercial.discovery_pages["/.well-known/does-not-exist"]).toBeUndefined();
    expect(funnel.commercial.free_executions.simulator).toBe(0);
    expect(funnel.commercial.tool_selection.simulator).toBe(0);
    expect(funnel.commercial.stages.technical_success).toBe(1);
    expect(funnel.commercial.by_outcome.tool_error).toBeGreaterThanOrEqual(1);
    expect(funnel.commercial.stages.task_completed).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(funnel.discovery_daily)).toBe(true);
    expect(JSON.stringify(funnel)).not.toContain("assurance-client/1.0");

    await app.close();
    await store.close();
  });
});
