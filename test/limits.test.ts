import { describe, expect, it } from "vitest";
import { testApp } from "./helpers.js";

describe("anonymous route limits", () => {
  it("limits scenario hits", async () => {
    const harness = await testApp({ rateLimitEnabled: true, runRateLimitMax: 2, scanRateLimitWindowMs: 60_000 });
    const hit = () => harness.app.inject({ method: "GET", url: "/v1/lab/runs/run_x/s/success" });
    expect((await hit()).statusCode).not.toBe(429);
    expect((await hit()).statusCode).not.toBe(429);
    expect((await hit()).statusCode).toBe(429);
    await harness.close();
  });

  it("limits mock pay", async () => {
    const harness = await testApp({ rateLimitEnabled: true, runRateLimitMax: 2, scanRateLimitWindowMs: 60_000 });
    const send = () => harness.app.inject({ method: "POST", url: "/v1/mock/pay", payload: { invoice: "lnmock1not-real" } });
    expect((await send()).statusCode).not.toBe(429);
    expect((await send()).statusCode).not.toBe(429);
    expect((await send()).statusCode).toBe(429);
    await harness.close();
  });

  it("limits finish", async () => {
    const harness = await testApp({ rateLimitEnabled: true, runRateLimitMax: 2, scanRateLimitWindowMs: 60_000 });
    const send = () => harness.app.inject({ method: "POST", url: "/v1/lab/runs/run_x/finish" });
    expect((await send()).statusCode).not.toBe(429);
    expect((await send()).statusCode).not.toBe(429);
    expect((await send()).statusCode).toBe(429);
    await harness.close();
  });

  it("limits MCP with the scan budget", async () => {
    const harness = await testApp({ rateLimitEnabled: true, scanRateLimitMax: 2, scanRateLimitWindowMs: 60_000 });
    const init = () =>
      harness.app.inject({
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
    expect((await init()).statusCode).toBe(200);
    expect((await init()).statusCode).toBe(200);
    expect((await init()).statusCode).toBe(429);
    await harness.close();
  });
});
