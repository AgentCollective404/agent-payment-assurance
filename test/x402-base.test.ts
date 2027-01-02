import { describe, expect, it } from "vitest";
import { buildApp } from "../src/build-app.js";
import { createTestConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import { assertX402Startup, paymentRequiredHeader } from "../src/payments/x402-base.js";
import { testApp } from "./helpers.js";

function paymentProof(nonce: string, overrides: { amount?: string } = {}): string {
  const amount = overrides.amount ?? "5000";
  return Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: {
        scheme: "exact",
        network: "eip155:84532",
        amount,
        asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
        payTo: "0x1111111111111111111111111111111111111111",
      },
      payload: {
        authorization: {
          from: "0x2222222222222222222222222222222222222222",
          to: "0x1111111111111111111111111111111111111111",
          value: amount,
          validAfter: 0,
          validBefore: 4_000_000_000,
          nonce,
        },
      },
    }),
  ).toString("base64");
}

describe("x402 base provider", () => {
  it("stays off by default and keeps verify on the mock paywall", async () => {
    const harness = await testApp();
    const response = await harness.app.inject({
      method: "POST",
      url: "/v1/verify",
      payload: { url: "https://example.com/paid" },
    });
    expect(response.statusCode).toBe(402);
    expect(response.headers["www-authenticate"]).toMatch(/^L402 /);
    expect(response.headers["payment-required"]).toBeTruthy();
    const status = await harness.app.inject({ method: "GET", url: "/status" });
    expect(status.json().payments.real_payments).toBe(false);
    await harness.close();
  });

  it("refuses Base mainnet unless both approval flags are set", () => {
    expect(() =>
      assertX402Startup({
        enabled: true,
        network: "base",
        payTo: "0x1111111111111111111111111111111111111111",
        approvedPayTo: "0x1111111111111111111111111111111111111111",
        realPaymentsEnabled: false,
        mainnetApproved: false,
      }),
    ).toThrow(/X402_MAINNET_APPROVED/);
    expect(() =>
      assertX402Startup({
        enabled: true,
        network: "base-sepolia",
        payTo: "0x1111111111111111111111111111111111111111",
        approvedPayTo: "0x1111111111111111111111111111111111111111",
        realPaymentsEnabled: false,
        mainnetApproved: false,
        verifyPriceUsd: 0.005,
      }),
    ).not.toThrow();
  });

  it("issues an x402 v2 challenge and accepts a facilitator settlement", async () => {
    const config = createTestConfig({
      x402: {
        enabled: true,
        network: "base-sepolia",
        payTo: "0x1111111111111111111111111111111111111111",
        approvedPayTo: "0x1111111111111111111111111111111111111111",
        facilitatorUrl: "https://x402.org/facilitator",
        mainnetApproved: false,
        verifyPriceUsd: 0.005,
        diagnosticsPriceUsd: 0.01,
        killSwitch: false,
        dailyPaidLimit: 100,
        dailyPayerLimit: 20,
        monthlySettlementLimit: 1000,
        priceCeilingUsd: 0.05,
        settlementFailureLimit: 3,
        operatorToken: null,
        dailyOutboundLimit: 1000,
        testDeployment: false,
        facilitator: "public",
      },
    });
    const store = createMemoryStore();
    const app = await buildApp({
      config,
      store,
      runtime: { publicBaseUrl: config.publicBaseUrl },
      fetcher: async () => ({
        url: "https://example.com/paid",
        finalUrl: "https://example.com/paid",
        status: 402,
        headers: {},
        body: "",
        truncated: false,
        latencyMs: 1,
        tls: { used: true, certificate_valid: true, valid_to: null, valid_from: null, error: null },
      }),
      x402Facilitator: {
        async verify() {
          return { isValid: true, payer: "0x2222222222222222222222222222222222222222" };
        },
        async settle() {
          return { success: true, transaction: "0xabc", payer: "0x2222222222222222222222222222222222222222" };
        },
      },
    });
    const unpaid = await app.inject({ method: "POST", url: "/v1/verify", payload: { url: "https://example.com/paid" } });
    expect(unpaid.statusCode).toBe(402);
    const required = unpaid.headers["payment-required"];
    expect(typeof required).toBe("string");
    const decoded = JSON.parse(Buffer.from(String(required), "base64").toString("utf8")) as {
      x402Version: number;
      accepts: Array<{ scheme: string; network: string; amount: string; asset: string }>;
      extensions: { bazaar: { description: string; schema: { $schema: string } } };
      resource: { serviceName: string };
    };
    expect(decoded.x402Version).toBe(2);
    expect(decoded.accepts[0]).toMatchObject({
      scheme: "exact",
      network: "eip155:84532",
      amount: "5000",
      asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    });
    expect(decoded.extensions.bazaar.description.length).toBeLessThanOrEqual(500);
    expect(decoded.extensions.bazaar.description.startsWith("Agent Assurance")).toBe(true);
    expect(decoded.extensions.bazaar.schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(decoded.resource.serviceName).toBe("Agent Assurance");

    const paid = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("nonce-1") },
      payload: { url: "https://example.com/paid" },
    });
    expect(paid.statusCode).toBe(200);
    const replay = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("nonce-1") },
      payload: { url: "https://example.com/paid" },
    });
    expect(replay.statusCode).toBe(409);
    expect(replay.json().charged).toBe(false);
    const wrongAmount = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("nonce-2", { amount: "1" }) },
      payload: { url: "https://example.com/paid" },
    });
    expect(wrongAmount.statusCode).toBe(402);
    expect(wrongAmount.json().charged).toBe(false);
    const diagnostics = await app.inject({ method: "POST", url: "/v1/diagnostics", payload: { url: "https://example.com/paid" } });
    expect(diagnostics.statusCode).toBe(503);
    expect(diagnostics.json().charged).toBe(false);
    const experiments = await app.inject({ method: "GET", url: "/v1/experiments" });
    expect(experiments.json().funnel.test.successful_payments).toMatchObject({
      count: 1,
      usdc_atomic: "5000",
      usdc: "0.005",
      lightning_msat: 0,
    });
    expect(experiments.json().funnel.commercial.successful_payments.count).toBe(0);
    const dashboard = await app.inject({ method: "GET", url: "/dashboard" });
    expect(dashboard.body).toContain("0.005 USDC");
    expect(dashboard.body).toContain("5000 atomic");
    await app.close();
    await store.close();
  });

  it("builds a sepolia payment-required header without a live payment", () => {
    const header = paymentRequiredHeader({
      settings: {
        enabled: true,
        network: "base-sepolia",
        payTo: "0x1111111111111111111111111111111111111111",
        facilitatorUrl: "https://x402.org/facilitator",
        verifyPriceUsd: 0.005,
        diagnosticsPriceUsd: 0.01,
      },
      resourceUrl: "https://agent-payment-assurance.apps.grok.bot/v1/verify",
      priceUsd: 0.005,
      description: "Use this when verifying one HTTP 402 response.",
    });
    const decoded = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { x402Version: number };
    expect(decoded.x402Version).toBe(2);
  });
});
