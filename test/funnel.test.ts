import { describe, expect, it } from "vitest";
import { testApp } from "./helpers.js";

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
    expect(funnel.commercial.pricing_requests).toBe(1);
    expect(funnel.test.free_executions.vet).toBe(1);
    expect(funnel.internal.tool_discovery).toBe(1);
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
});
