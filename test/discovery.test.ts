import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { testApp } from "./helpers.js";

describe("agent discovery", () => {
  it("serves llms.txt, skill.md, robots.txt, and MCP discovery documents", async () => {
    const harness = await testApp();

    const llms = await harness.app.inject({ method: "GET", url: "/llms.txt" });
    expect(llms.statusCode).toBe(200);
    expect(llms.headers["content-type"]).toMatch(/text\/plain/);
    expect(llms.headers["cache-control"]).toContain("public");
    expect(llms.body.startsWith("# Agent Assurance")).toBe(true);
    expect(llms.body).toContain("trusted before your agent acts");
    expect(llms.body).toContain("Use this when");
    expect(llms.body).toContain("scan_endpoint");
    expect(llms.body).toContain("check_catalog_drift");
    expect(llms.body).toContain("https://agent-payment-assurance.apps.grok.bot/mcp");
    expect(llms.body).toContain("POST /v1/vet");
    expect(llms.body).toContain("POST /v1/drift");
    expect(llms.body).toContain("https://merchant.example/paid");
    expect(llms.body).toContain("could_not_check");

    const skill = await harness.app.inject({ method: "GET", url: "/skill.md" });
    expect(skill.statusCode).toBe(200);
    expect(skill.headers["content-type"]).toMatch(/text\/markdown/);
    expect(skill.body).toContain("POST /v1/vet");
    expect(skill.body).toContain("POST /v1/drift");
    expect(skill.body).toContain("scan_endpoint");
    expect(skill.body).toContain("get_readiness_report");

    const robots = await harness.app.inject({ method: "GET", url: "/robots.txt" });
    expect(robots.statusCode).toBe(200);
    expect(robots.headers["content-type"]).toMatch(/text\/plain/);
    expect(robots.body).toContain("Allow: /");
    expect(robots.body).toContain("Allow: /llms.txt");
    expect(robots.body).toContain("Allow: /skill.md");
    expect(robots.body).toContain("Allow: /mcp");
    expect(robots.body).not.toContain("Disallow: /mcp");

    const manifest = await harness.app.inject({ method: "GET", url: "/.well-known/mcp.json" });
    expect(manifest.statusCode).toBe(200);
    expect(manifest.headers["content-type"]).toMatch(/application\/json/);
    expect(manifest.json()).toMatchObject({
      name: "io.github.AgentCollective404/agent-payment-assurance",
      title: "Agent Assurance",
      version: "4.1.0",
      websiteUrl: "https://agent-payment-assurance.apps.grok.bot",
    });
    expect(manifest.json().description.length).toBeLessThanOrEqual(100);
    expect(JSON.parse(readFileSync("server.json", "utf8"))).toEqual(manifest.json());

    const card = await harness.app.inject({ method: "GET", url: "/.well-known/mcp/server-card.json" });
    expect(card.statusCode).toBe(200);
    expect(card.json().mcp_url).toBe("https://agent-payment-assurance.apps.grok.bot/mcp");
    expect(card.json().transport).toBe("streamable-http");
    expect(card.json().tools.map((tool: { name: string }) => tool.name)).toEqual([
      "scan_endpoint",
      "check_catalog_drift",
      "start_simulator_run",
      "get_readiness_report",
    ]);
    expect(card.json().icons[0].src).toBe("https://agent-payment-assurance.apps.grok.bot/icon.png");

    const official = await harness.app.inject({ method: "GET", url: "/mcp/server-card" });
    expect(official.statusCode).toBe(200);
    expect(official.headers["content-type"]).toMatch(/application\/mcp-server-card\+json/);
    expect(official.json().$schema).toBe("https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json");
    expect(official.json().remotes[0].url).toBe("https://agent-payment-assurance.apps.grok.bot/mcp");

    const openapi = await harness.app.inject({ method: "GET", url: "/openapi.json" });
    expect(openapi.json().openapi).toBe("3.1.0");
    expect(openapi.json().info.title).toBe("Agent Assurance");
    expect(openapi.json().info.version).toBe("4.1.0");
    expect(openapi.json().paths["/v1/vet"].post.summary.startsWith("Use this when")).toBe(true);
    expect(openapi.json().paths["/v1/drift"].post.summary.startsWith("Use this when")).toBe(true);
    expect(openapi.json().paths["/v1/lab/runs"].post.summary.startsWith("Use this when")).toBe(true);

    const status = await harness.app.inject({ method: "GET", url: "/status" });
    expect(status.json().version).toBe("4.1.0");
    expect(status.json().payments.real_payments).toBe(false);

    await harness.close();
  });
});
