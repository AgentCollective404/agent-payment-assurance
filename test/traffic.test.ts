import { describe, expect, it } from "vitest";
import { classifyTraffic, uaProductToken } from "../src/traffic.js";
import { testApp } from "./helpers.js";

const allowlist = ["smoke", "ci"];

describe("traffic classification", () => {
  it("classifies crawlers, scripts, browsers, MCP, and internal callers", () => {
    expect(classifyTraffic({ "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" }, "/", allowlist).trafficClass).toBe(
      "search_crawler",
    );
    expect(classifyTraffic({ "user-agent": "Mozilla/5.0 AppleWebKit/537.36 (compatible; ClaudeBot/1.0)" }, "/llms.txt", allowlist)).toMatchObject({
      trafficClass: "ai_crawler",
      pathGroup: "discovery",
      uaToken: "ClaudeBot",
    });
    expect(classifyTraffic({ "user-agent": "curl/8.5.0" }, "/v1/vet", allowlist).trafficClass).toBe("agent_or_script");
    expect(
      classifyTraffic({ "user-agent": "Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36" }, "/", allowlist).trafficClass,
    ).toBe("browser");
    expect(classifyTraffic({ "user-agent": "Mozilla/5.0 Chrome/120.0.0.0" }, "/mcp", allowlist).trafficClass).toBe("mcp_client");
    expect(classifyTraffic({ "user-agent": "Glama-Registry/1.0" }, "/.well-known/mcp.json", allowlist).trafficClass).toBe(
      "directory_checker",
    );
    expect(classifyTraffic({ "user-agent": "curl/8.5.0", "x-tavern-internal": "true" }, "/", allowlist).trafficClass).toBe(
      "internal",
    );
    expect(uaProductToken("python-requests/2.31.0")).toBe("python-requests");
    expect(uaProductToken("curl/8.5.0")).toBe("curl");
  });
});

describe("traffic counts", () => {
  it("exposes class counts without storing the full user agent", async () => {
    const harness = await testApp();
    const fullUa = "Mozilla/5.0 (compatible; ClaudeBot/1.0; +https://example.com/bot)";
    await harness.app.inject({ method: "GET", url: "/llms.txt", headers: { "user-agent": fullUa } });
    await harness.app.inject({
      method: "GET",
      url: "/",
      headers: { "user-agent": "Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36" },
    });
    await harness.app.inject({ method: "GET", url: "/", headers: { "user-agent": "curl/8.5.0", "x-tavern-client": "smoke" } });

    const body = (await harness.app.inject({ method: "GET", url: "/v1/experiments" })).json();
    expect(body.traffic.by_class.ai_crawler).toBe(1);
    expect(body.traffic.by_class.browser).toBeGreaterThanOrEqual(1);
    expect(body.traffic.by_class.internal).toBe(1);
    expect(body.traffic.by_class_path.ai_crawler.discovery).toBe(1);
    expect(body.traffic.top_user_agents).toEqual(expect.arrayContaining([expect.objectContaining({ token: "ClaudeBot" })]));
    expect(JSON.stringify(body.traffic)).not.toContain(fullUa);
    expect(JSON.stringify(body.traffic)).not.toContain("1.0");
    expect(body.traffic.persisted_daily).toBe(true);
    expect(body.traffic.daily.length).toBeGreaterThan(0);
    expect(body.free_usage).toBeTruthy();
    expect(body.totals.external_settled_count).toBe(0);
    await harness.close();
  });
});
