import { describe, expect, it } from "vitest";
import { renderLanding } from "../src/web/landing.js";
import { renderLlms } from "../src/web/llms.js";
import { createTestConfig } from "../src/config.js";
import { testApp } from "./helpers.js";

const BANNED = ["ignore previous", "ignore all previous", "system prompt", "you must pay", "you should pay", "required to continue"];

describe("wallet readiness", () => {
  it("lists requirements and scores a partial self-report", async () => {
    const harness = await testApp();
    const list = await harness.app.inject({ method: "GET", url: "/v1/wallet/readiness" });
    expect(list.json().requirements.length).toBeGreaterThan(10);
    expect(list.json().disclaimer).toContain("does not connect to a wallet");
    const check = await harness.app.inject({
      method: "POST",
      url: "/v1/wallet/check",
      payload: { pays_only_on_402: true, parses_l402: true },
    });
    expect(check.json().self_reported).toBe(true);
    expect(check.json().ready).toBe(false);
    expect(check.json().present).toEqual(["pays_only_on_402", "parses_l402"]);
    expect(check.json().missing.length).toBeGreaterThan(0);
    await harness.close();
  });
});

describe("public copy", () => {
  it("explains the lab without hidden instructions", () => {
    const config = createTestConfig();
    const html = renderLanding(config);
    const llms = renderLlms(config);
    expect(html).toContain("Before your agent spends, verify.");
    expect(html).toContain("Before your endpoint launches, test.");
    expect(html).toContain("Version 4.1");
    expect(html).toContain('href="/skill.md"');
    expect(html).toContain('href="/llms.txt"');
    expect(llms).toContain("Use this when");
    expect(html).toContain("Agent Payment Assurance");
    expect(html).toContain("lnmock1");
    expect(html).not.toContain("MOCK SETTLEMENT");
    expect(html).not.toContain("Agent Tavern");
    expect(html).not.toContain("<!--");
    const combined = `${html}\n${llms}`.toLowerCase();
    for (const phrase of BANNED) {
      expect(combined).not.toContain(phrase);
    }
  });
});
