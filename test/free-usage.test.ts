import { describe, expect, it } from "vitest";
import { freeUsageKind, isInternalFreeUsage } from "../src/free-usage.js";
import { testApp } from "./helpers.js";

describe("free usage classification", () => {
  it("maps only the free routes", () => {
    expect(freeUsageKind("GET", "/")).toBe("homepage");
    expect(freeUsageKind("GET", "/?format=json")).toBe("homepage");
    expect(freeUsageKind("POST", "/v1/vet")).toBe("preflight");
    expect(freeUsageKind("POST", "/v1/lab/runs")).toBe("failure_simulator");
    expect(freeUsageKind("POST", "/mcp")).toBe("mcp");
    expect(freeUsageKind("POST", "/v1/drift")).toBe("drift");
    expect(freeUsageKind("GET", "/v1/experiments")).toBeNull();
    expect(freeUsageKind("POST", "/v1/verify")).toBeNull();
  });

  it("treats allowlisted clients and the internal marker as internal", () => {
    const allowlist = ["smoke", "ci"];
    expect(isInternalFreeUsage({ "x-tavern-client": "smoke" }, allowlist)).toBe(true);
    expect(isInternalFreeUsage({ "x-tavern-internal": "ci" }, allowlist)).toBe(true);
    expect(isInternalFreeUsage({ "x-tavern-internal": "true" }, allowlist)).toBe(true);
    expect(isInternalFreeUsage({ "x-tavern-client": "visitor" }, allowlist)).toBe(false);
    expect(isInternalFreeUsage({}, allowlist)).toBe(false);
  });
});

describe("free usage counts", () => {
  it("counts external free requests and leaves paid settlement totals alone", async () => {
    const harness = await testApp();
    await harness.app.inject({ method: "GET", url: "/" });
    await harness.app.inject({ method: "POST", url: "/v1/vet", payload: { url: "http://127.0.0.1/" } });
    await harness.app.inject({
      method: "POST",
      url: "/v1/lab/runs",
      payload: { spend_limit_msat: 100_000, accepted_networks: ["mock:lightning"] },
    });
    await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers: { accept: "application/json, text/event-stream" },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "visitor", version: "0" } },
      },
    });

    const body = (await harness.app.inject({ method: "GET", url: "/v1/experiments" })).json();
    expect(body.free_usage).toMatchObject({
      process_local: true,
      homepage: 1,
      preflight: 1,
      failure_simulator: 1,
      mcp: 1,
      total: 4,
    });
    expect(typeof body.free_usage.since).toBe("string");
    expect(Number.isNaN(Date.parse(body.free_usage.since))).toBe(false);
    expect(body.totals.external_settled_count).toBe(0);
    expect(body.totals.external_settled_msat).toBe(0);
    await harness.close();
  });

  it("excludes internal clients and the internal marker", async () => {
    const harness = await testApp();
    await harness.app.inject({ method: "GET", url: "/", headers: { "x-tavern-client": "smoke" } });
    await harness.app.inject({
      method: "POST",
      url: "/v1/lab/runs",
      headers: { "x-tavern-internal": "true" },
      payload: { spend_limit_msat: 100_000, accepted_networks: ["mock:lightning"] },
    });
    await harness.app.inject({ method: "GET", url: "/" });

    const body = (await harness.app.inject({ method: "GET", url: "/v1/experiments" })).json();
    expect(body.free_usage.homepage).toBe(1);
    expect(body.free_usage.failure_simulator).toBe(0);
    expect(body.free_usage.total).toBe(1);
    expect(body.totals.external_settled_count).toBe(0);
    await harness.close();
  });
});
