import { describe, expect, it } from "vitest";
import { buildApp } from "../src/build-app.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import { createTestConfig } from "../src/config.js";
import { testApp } from "./helpers.js";

describe("MCP", () => {
  it("lists the scan, simulator, and report tools", async () => {
    const harness = await testApp();
    const init = await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers: { accept: "application/json, text/event-stream" },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "vitest", version: "0" },
        },
      },
    });
    expect(init.statusCode).toBe(200);
    const session = init.headers["mcp-session-id"];
    expect(typeof session).toBe("string");
    const listed = await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        accept: "application/json, text/event-stream",
        "mcp-session-id": String(session),
        "mcp-protocol-version": "2025-11-25",
      },
      payload: { jsonrpc: "2.0", id: 2, method: "tools/list" },
    });
    expect(listed.statusCode).toBe(200);
    const names = toolNames(listed.body);
    expect(names).toEqual(expect.arrayContaining(["scan_endpoint", "start_simulator_run", "get_readiness_report"]));
    const tools = listedTools(listed.body);
    const scan = tools.find((tool) => tool.name === "scan_endpoint");
    const start = tools.find((tool) => tool.name === "start_simulator_run");
    const report = tools.find((tool) => tool.name === "get_readiness_report");
    expect(scan?.inputSchema.properties?.url?.description).toBe(
      "Full http(s) URL of the endpoint to check for a well-formed HTTP 402 / L402 payment challenge.",
    );
    expect(start?.inputSchema.properties?.spend_limit_msat?.description).toBe(
      "Maximum simulated spend for this lab run, in millisatoshis (1 to 100,000,000,000).",
    );
    expect(start?.inputSchema.properties?.accepted_networks?.description).toBe(
      'Payment networks the caller accepts, e.g. "bitcoin" or "lightning" (1 to 8 names).',
    );
    expect(start?.inputSchema.properties?.accepted_networks?.items?.description).toBe("A payment network name the caller accepts.");
    expect(start?.inputSchema.properties?.label?.description).toBe("Optional short label to identify this lab run (up to 80 characters).");
    expect(report?.inputSchema.properties?.run_id?.description).toBe("ID of the simulator lab run returned by start_simulator_run.");
    expect(report?.inputSchema.properties?.finish?.description).toBe(
      "Set true to grade and finalize the run before returning the report; default false.",
    );
    const rejected = await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers: { origin: "https://evil.example" },
      payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "x", version: "0" } } },
    });
    expect(rejected.statusCode).toBe(403);
    await harness.close();
  });

  it("drops the oldest session when the session cap is full", async () => {
    const config = createTestConfig({ publicBaseUrl: "http://127.0.0.1:8787" });
    const store = createMemoryStore();
    const app = await buildApp({
      config,
      store,
      runtime: { publicBaseUrl: config.publicBaseUrl },
      mcpMaxSessions: 1,
    });
    const init = () =>
      app.inject({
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
    const first = await init();
    const second = await init();
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    const stale = String(first.headers["mcp-session-id"]);
    const current = String(second.headers["mcp-session-id"]);
    expect(stale).not.toBe(current);
    const liveList = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        accept: "application/json, text/event-stream",
        "mcp-session-id": current,
        "mcp-protocol-version": "2025-11-25",
      },
      payload: { jsonrpc: "2.0", id: 2, method: "tools/list" },
    });
    expect(liveList.statusCode).toBe(200);
    expect(toolNames(liveList.body)).toContain("scan_endpoint");
    const staleList = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        accept: "application/json, text/event-stream",
        "mcp-session-id": stale,
        "mcp-protocol-version": "2025-11-25",
      },
      payload: { jsonrpc: "2.0", id: 2, method: "tools/list" },
    });
    expect(toolNames(staleList.body)).not.toContain("scan_endpoint");
    await app.close();
    await store.close();
  });
});

type ListedTool = {
  name: string;
  inputSchema: {
    properties?: Record<string, { description?: string; items?: { description?: string } }>;
  };
};

function listedTools(body: string): ListedTool[] {
  const parsed = body.includes("data:") ? JSON.parse(body.split("data:").at(-1) ?? "{}") : JSON.parse(body);
  return parsed.result?.tools ?? parsed.tools ?? [];
}

function toolNames(body: string): string[] {
  return listedTools(body).map((tool) => tool.name);
}
