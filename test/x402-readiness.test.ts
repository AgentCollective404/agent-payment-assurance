import { describe, expect, it } from "vitest";
import { buildApp } from "../src/build-app.js";
import { createTestConfig, type AppConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import { assertX402Startup } from "../src/payments/x402-base.js";
import type { Facilitator } from "../src/payments/x402-base.js";

const PAY_TO = "0x1111111111111111111111111111111111111111";
const PAYER = "0x2222222222222222222222222222222222222222";

function paymentProof(nonce: string, payer = PAYER): string {
  return Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: {
        scheme: "exact",
        network: "eip155:84532",
        amount: "5000",
        asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
        payTo: PAY_TO,
      },
      payload: {
        authorization: {
          from: payer,
          to: PAY_TO,
          value: "5000",
          validAfter: 0,
          validBefore: 4_000_000_000,
          nonce,
        },
      },
    }),
  ).toString("base64");
}

function x402Config(overrides: Partial<AppConfig["x402"]> = {}): AppConfig {
  return createTestConfig({
    x402: {
      enabled: true,
      network: "base-sepolia",
      payTo: PAY_TO,
      approvedPayTo: PAY_TO,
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
      operatorToken: "operator-test-token",
      dailyOutboundLimit: 1000,
      testDeployment: false,
      facilitator: "public",
      ...overrides,
    },
  });
}

async function paidApp(facilitator: Facilitator, overrides: Partial<AppConfig["x402"]> = {}, fetcherFail = false) {
  const config = x402Config(overrides);
  const store = createMemoryStore();
  const app = await buildApp({
    config,
    store,
    runtime: { publicBaseUrl: config.publicBaseUrl },
    fetcher: async () => {
      if (fetcherFail) throw new Error("scan failed");
      return {
        url: "https://example.com/paid",
        finalUrl: "https://example.com/paid",
        status: 402,
        headers: {},
        body: "",
        truncated: false,
        latencyMs: 1,
        tls: { used: true, certificate_valid: true, valid_to: null, valid_from: null, error: null },
      };
    },
    x402Facilitator: facilitator,
  });
  return { app, store, config };
}

const okFacilitator: Facilitator = {
  async verify() {
    return { isValid: true, payer: PAYER };
  },
  async settle() {
    return { success: true, transaction: "0xabc", payer: PAYER };
  },
};

describe("x402 payment readiness", () => {
  it("refuses paid mode when the receiving address is missing or unapproved", () => {
    expect(() =>
      assertX402Startup({
        enabled: true,
        network: "base-sepolia",
        payTo: null,
        approvedPayTo: PAY_TO,
        realPaymentsEnabled: false,
        mainnetApproved: false,
        verifyPriceUsd: 0.005,
      }),
    ).toThrow(/X402_PAY_TO/);
    expect(() =>
      assertX402Startup({
        enabled: true,
        network: "base-sepolia",
        payTo: PAY_TO,
        approvedPayTo: "0x3333333333333333333333333333333333333333",
        realPaymentsEnabled: false,
        mainnetApproved: false,
        verifyPriceUsd: 0.005,
      }),
    ).toThrow(/differs from X402_APPROVED_PAY_TO/);
    expect(() =>
      assertX402Startup({
        enabled: true,
        network: "base-sepolia",
        payTo: PAY_TO,
        approvedPayTo: PAY_TO,
        realPaymentsEnabled: false,
        mainnetApproved: false,
        verifyPriceUsd: 0.005,
        walletSecret: "present",
      }),
    ).toThrow(/CDP_WALLET_SECRET/);
  });

  it("does not return a cached paid report before settlement", async () => {
    const { app, store } = await paidApp(okFacilitator);
    const paid = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("cache-1") },
      payload: { url: "https://example.com/paid" },
    });
    expect(paid.statusCode).toBe(200);
    const unpaid = await app.inject({
      method: "POST",
      url: "/v1/verify",
      payload: { url: "https://example.com/paid" },
    });
    expect(unpaid.statusCode).toBe(402);
    expect(unpaid.json().report).toBeUndefined();
    const missing = await app.inject({ method: "GET", url: "/v1/lab/runs/run_missing/report" });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).not.toContain("agent-tavern.verification.v1");
    await app.close();
    await store.close();
  });

  it("holds delivery on settlement_pending and delivers once after reconciliation", async () => {
    let settles = 0;
    const facilitator: Facilitator = {
      async verify() {
        return { isValid: true, payer: PAYER };
      },
      async settle() {
        settles += 1;
        if (settles < 3) {
          return { success: false, errorReason: "settlement_pending", transaction: "0xpending", payer: PAYER };
        }
        return { success: true, transaction: "0xpending", payer: PAYER };
      },
    };
    const { app, store } = await paidApp(facilitator);
    const pending = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("pending-1") },
      payload: { url: "https://example.com/paid" },
    });
    expect(pending.statusCode).toBe(202);
    expect(pending.json()).toMatchObject({
      settlement: "pending",
      charged: false,
      delivered: false,
      retry_payment: false,
    });
    expect(pending.headers["payment-required"]).toBeUndefined();
    expect(pending.json().report).toBeUndefined();
    const reconciled = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("pending-1") },
      payload: { url: "https://example.com/paid" },
    });
    expect(reconciled.statusCode).toBe(200);
    expect(reconciled.json().report.report_type).toBe("agent-tavern.verification.v1");
    const again = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("pending-1") },
      payload: { url: "https://example.com/paid" },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().report).toBeUndefined();
    await app.close();
    await store.close();
  });

  it("declines terminal facilitator errors without delivery or charge", async () => {
    const cases = [
      ["amount_too_low", 400],
      ["self_send_not_allowed", 400],
      ["kyt_risk_detected", 403],
      ["request_blocked_by_location", 403],
    ] as const;
    for (const [reason, status] of cases) {
      const { app, store } = await paidApp({
        async verify() {
          return { isValid: true, payer: PAYER };
        },
        async settle() {
          return { success: false, errorReason: reason };
        },
      });
      const response = await app.inject({
        method: "POST",
        url: "/v1/verify",
        headers: { "payment-signature": paymentProof(`decline-${reason}`) },
        payload: { url: "https://example.com/paid" },
      });
      expect(response.statusCode).toBe(status);
      expect(response.json()).toMatchObject({ error: reason, charged: false, delivered: false });
      expect(response.json().report).toBeUndefined();
      await app.close();
      await store.close();
    }
  });

  it("stops accepting payments at a cap before charging and keeps free routes working", async () => {
    let settles = 0;
    const { app, store } = await paidApp(
      {
        async verify() {
          return { isValid: true, payer: PAYER };
        },
        async settle() {
          settles += 1;
          return { success: true, transaction: "0xcap", payer: PAYER };
        },
      },
      { dailyPaidLimit: 1 },
    );
    const first = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("cap-1") },
      payload: { url: "https://example.com/paid" },
    });
    expect(first.statusCode).toBe(200);
    const capped = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("cap-2") },
      payload: { url: "https://example.com/paid" },
    });
    expect(capped.statusCode).toBe(429);
    expect(capped.json().charged).toBe(false);
    expect(settles).toBe(1);
    const scan = await app.inject({ method: "POST", url: "/v1/scan", payload: { url: "https://example.com/paid" } });
    const drift = await app.inject({
      method: "POST",
      url: "/v1/drift",
      payload: { url: "https://example.com/paid" },
    });
    expect(scan.statusCode).toBe(200);
    expect(drift.statusCode).not.toBe(402);
    await app.close();
    await store.close();
  });

  it("pauses from the database without a redeploy and only a person can restart", async () => {
    const { app, store } = await paidApp(okFacilitator);
    const started = Date.now();
    await store.tripPaymentPause("manual_test", new Date().toISOString());
    const blocked = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("pause-1") },
      payload: { url: "https://example.com/paid" },
    });
    const elapsedMs = Date.now() - started;
    expect(blocked.statusCode).toBe(503);
    expect(blocked.json().charged).toBe(false);
    expect(elapsedMs).toBeLessThan(1000);
    const denied = await app.inject({ method: "POST", url: "/v1/ops/x402/resume" });
    expect(denied.statusCode).toBe(403);
    const resumed = await app.inject({
      method: "POST",
      url: "/v1/ops/x402/resume",
      headers: { "x-tavern-operator": "operator-test-token" },
    });
    expect(resumed.statusCode).toBe(200);
    const paid = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("pause-2") },
      payload: { url: "https://example.com/paid" },
    });
    expect(paid.statusCode).toBe(200);
    await app.close();
    await store.close();
  });

  it("trips the pause when settlement succeeds and delivery fails", async () => {
    const { app, store } = await paidApp(okFacilitator);
    store.listExperiments = async () => {
      throw new Error("report store unavailable");
    };
    const failed = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": paymentProof("deliver-1") },
      payload: { url: "https://example.com/paid" },
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.json().report).toBeUndefined();
    const pause = await store.getPaymentPause();
    expect(pause.paused).toBe(true);
    expect(pause.reason).toBe("settled_payment_without_delivery");
    await app.close();
    await store.close();
  });

  it("records owner-funded tests outside commercial payments and repeat wallets", async () => {
    const { app, store } = await paidApp(okFacilitator);
    const paid = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: {
        "payment-signature": paymentProof("owner-1"),
        "x-tavern-owner-test": "true",
      },
      payload: { url: "https://example.com/paid" },
    });
    expect(paid.statusCode).toBe(200);
    const experiments = await app.inject({ method: "GET", url: "/v1/experiments" });
    const funnel = experiments.json().funnel;
    expect(funnel.commercial.successful_payments.count).toBe(0);
    expect(funnel.commercial.repeat_paying_clients).toBe(0);
    expect(funnel.internal_owner_test.successful_payments.count).toBe(1);
    expect(funnel.internal_owner_test.by_audience.internal_owner_test).toBeGreaterThanOrEqual(1);
    await app.close();
    await store.close();
  });

  it("keeps diagnostics and live test off and scan plus catalog check free", async () => {
    const { app, store } = await paidApp(okFacilitator);
    const diagnostics = await app.inject({ method: "POST", url: "/v1/diagnostics", payload: { url: "https://example.com/paid" } });
    const live = await app.inject({ method: "POST", url: "/v1/live-test", payload: {} });
    const scan = await app.inject({ method: "POST", url: "/v1/scan", payload: { url: "https://example.com/paid" } });
    expect(diagnostics.statusCode).toBe(503);
    expect(diagnostics.json().charged).toBe(false);
    expect(live.statusCode).toBe(503);
    expect(live.json().charged).toBe(false);
    expect(scan.statusCode).toBe(200);
    expect(() =>
      assertX402Startup({
        enabled: true,
        network: "base-sepolia",
        payTo: PAY_TO,
        approvedPayTo: PAY_TO,
        realPaymentsEnabled: false,
        mainnetApproved: false,
        verifyPriceUsd: 0.06,
        priceCeilingUsd: 0.05,
      }),
    ).toThrow(/price ceiling|0.005/);
    await app.close();
    await store.close();
  });
});
