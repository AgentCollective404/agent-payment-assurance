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

function toolNames(body: string): string[] {
  const parsed = body.includes("data:") ? JSON.parse(body.split("data:").at(-1) ?? "{}") : JSON.parse(body);
  const tools = parsed.result?.tools ?? parsed.tools ?? [];
  return tools.map((tool: { name: string }) => tool.name);
}
