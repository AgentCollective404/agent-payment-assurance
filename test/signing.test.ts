import { describe, expect, it } from "vitest";
import { createTestConfig } from "../src/config.js";
import { canonicalJson, publicKeyOf, signDocument, verifyDocument } from "../src/reports/signing.js";
import { testApp } from "./helpers.js";

describe("report signatures", () => {
  it("canonicalizes object keys", () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });

  it("signs and verifies a document, and rejects a changed field", async () => {
    const config = createTestConfig();
    const signed = await signDocument(
      { report_type: "agent-tavern.readiness.v1", score: { passed: 8, total: 10, display: "8/10" } },
      config.signingPrivateKey,
    );
    const publicKey = await publicKeyOf(config.signingPrivateKey);
    expect((await verifyDocument(signed, publicKey)).valid).toBe(true);
    const tampered = structuredClone(signed);
    const score = tampered.score as { passed: number };
    score.passed = 10;
    expect((await verifyDocument(tampered, publicKey)).valid).toBe(false);
  });

  it("verifies through the HTTP endpoint and refuses a tampered report", async () => {
    const harness = await testApp();
    const signed = await signDocument({ report_type: "sample", n: 1 }, harness.config.signingPrivateKey);
    const ok = await harness.app.inject({ method: "POST", url: "/v1/reports/verify", payload: signed });
    expect(ok.json()).toMatchObject({ valid: true, reason: null });
    const tampered = { ...signed, n: 2 };
    const bad = await harness.app.inject({ method: "POST", url: "/v1/reports/verify", payload: tampered });
    expect(bad.json().valid).toBe(false);
    const key = await harness.app.inject({ method: "GET", url: "/v1/signing-key" });
    expect(key.json().alg).toBe("Ed25519");
    expect(key.json().purpose).toContain("not a Bitcoin");
    await harness.close();
  });
});
