import { describe, expect, it } from "vitest";
import { buildApp } from "../src/build-app.js";
import { createTestConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import { assertX402Startup, VERIFY_DISCOVERY_DESCRIPTION, VERIFY_DISCOVERY_INPUT } from "../src/payments/x402-base.js";
import { cdpJwt } from "../src/payments/cdp-auth.js";

const PAY_TO = "0x1111111111111111111111111111111111111111";

function x402Config() {
  return createTestConfig({
    publicBaseUrl: "https://assurance-sepolia.example",
    x402: {
      enabled: true,
      network: "base-sepolia",
      payTo: PAY_TO,
      approvedPayTo: PAY_TO,
      facilitatorUrl: "https://api.cdp.coinbase.com/platform/v2/x402",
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
      testDeployment: true,
      facilitator: "cdp",
    },
  });
}

describe("bazaar discovery challenge", () => {
  it("returns a 402 for an empty body and for the metadata example input", async () => {
    const config = x402Config();
    const store = createMemoryStore();
    const app = await buildApp({ config, store, runtime: { publicBaseUrl: config.publicBaseUrl } });
    const empty = await app.inject({ method: "POST", url: "/v1/verify" });
    const example = await app.inject({
      method: "POST",
      url: "/v1/verify",
      payload: VERIFY_DISCOVERY_INPUT.body,
    });
    expect(empty.statusCode).toBe(402);
    expect(example.statusCode).toBe(402);
    expect(empty.headers["payment-required"]).toBeTruthy();
    const decoded = JSON.parse(Buffer.from(String(empty.headers["payment-required"]), "base64").toString("utf8")) as {
      x402Version: number;
      resource: { url: string; serviceName: string; iconUrl: string; description: string; tags: string[] };
      accepts: Array<{ network: string; amount: string }>;
      extensions: { bazaar: { description: string; info: { input: unknown }; schema: { properties: { output: unknown } } } };
    };
    expect(decoded.x402Version).toBe(2);
    expect(decoded.accepts[0]?.network).toBe("eip155:84532");
    expect(decoded.resource.url).toBe("https://assurance-sepolia.example/v1/verify");
    expect(decoded.resource.iconUrl).toBe("https://assurance-sepolia.example/icon.png");
    expect(decoded.resource.serviceName).toBe("Agent Assurance");
    expect(decoded.resource.tags).toEqual(["x402", "x402 preflight", "x402 endpoint check", "L402", "signed report"]);
    expect(decoded.extensions.bazaar.schema.properties.output).toMatchObject({
      required: ["cached", "charged", "report"],
    });
    expect(decoded.extensions.bazaar.description).toBe(VERIFY_DISCOVERY_DESCRIPTION);
    expect(decoded.extensions.bazaar.description.length).toBeLessThanOrEqual(500);
    expect(decoded.extensions.bazaar.description).not.toMatch(/\b(use this|call|send|click)\b/i);
    expect(decoded.extensions.bazaar.info.input).toEqual(VERIFY_DISCOVERY_INPUT);
    expect(decoded.extensions.bazaar.schema.properties.output).toBeTruthy();
    const openapi = await app.inject({ method: "GET", url: "/openapi.json" });
    expect(openapi.json().paths["/v1/verify"].post.responses["200"].content["application/json"].schema.required).toEqual([
      "cached",
      "charged",
      "report",
    ]);
    await app.close();
    await store.close();
  });

  it("rejects a malformed paid request before settlement", async () => {
    let settled = 0;
    const config = x402Config();
    const store = createMemoryStore();
    const app = await buildApp({
      config,
      store,
      runtime: { publicBaseUrl: config.publicBaseUrl },
      x402Facilitator: {
        async verify() {
          return { isValid: true };
        },
        async settle() {
          settled += 1;
          return { success: true, transaction: "0xabc" };
        },
      },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": "e30=" },
      payload: {},
    });
    expect(response.statusCode).toBe(400);
    expect(settled).toBe(0);
    await app.close();
    await store.close();
  });

  it("includes discovery metadata in the settle payload", async () => {
    let seen: unknown;
    const config = x402Config();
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
        async settle(payload) {
          seen = payload;
          return { success: true, transaction: "0xabc", payer: "0x2222222222222222222222222222222222222222", bazaarStatus: "processing" };
        },
      },
    });
    const proof = Buffer.from(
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
            from: "0x2222222222222222222222222222222222222222",
            to: PAY_TO,
            value: "5000",
            validAfter: 0,
            validBefore: 4_000_000_000,
            nonce: "bazaar-settle-1",
          },
        },
      }),
    ).toString("base64");
    const paid = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": proof },
      payload: { url: "https://example.com/paid" },
    });
    expect(paid.statusCode).toBe(200);
    const payload = seen as { resource?: { url?: string }; extensions?: { bazaar?: { description?: string } } };
    expect(payload.resource?.url).toBe("https://assurance-sepolia.example/v1/verify");
    expect(payload.extensions?.bazaar?.description).toBe(VERIFY_DISCOVERY_DESCRIPTION);
    expect((seen as { extensions?: { bazaar?: unknown } }).extensions?.bazaar).toBeTruthy();
    await app.close();
    await store.close();
  });

  it("adds resource and bazaar metadata when the buyer omits them", async () => {
    let seen: unknown;
    const config = x402Config();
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
        async settle(payload) {
          seen = payload;
          return { success: true, transaction: "0xabc", payer: "0x2222222222222222222222222222222222222222" };
        },
      },
    });
    const proof = Buffer.from(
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
            from: "0x2222222222222222222222222222222222222222",
            to: PAY_TO,
            value: "5000",
            validAfter: 0,
            validBefore: 4_000_000_000,
            nonce: "bazaar-missing-1",
          },
        },
      }),
    ).toString("base64");
    const paid = await app.inject({
      method: "POST",
      url: "/v1/verify",
      headers: { "payment-signature": proof },
      payload: { url: "https://example.com/paid" },
    });
    expect(paid.statusCode).toBe(200);
    const payload = seen as { resource?: { url?: string }; extensions?: { bazaar?: unknown } };
    expect(payload.resource?.url).toBe("https://assurance-sepolia.example/v1/verify");
    expect(payload.extensions?.bazaar).toBeTruthy();
    await app.close();
    await store.close();
  });

  it("refuses a test deployment on mainnet or the production hostname", () => {
    expect(() =>
      assertX402Startup({
        enabled: true,
        network: "base",
        payTo: PAY_TO,
        approvedPayTo: PAY_TO,
        realPaymentsEnabled: true,
        mainnetApproved: true,
        verifyPriceUsd: 0.005,
        facilitatorUrl: "https://api.cdp.coinbase.com/platform/v2/x402",
        testDeployment: true,
        publicBaseUrl: "https://assurance-sepolia.example",
      }),
    ).toThrow(/Base Sepolia/);
    expect(() =>
      assertX402Startup({
        enabled: true,
        network: "base-sepolia",
        payTo: PAY_TO,
        approvedPayTo: PAY_TO,
        realPaymentsEnabled: false,
        mainnetApproved: false,
        verifyPriceUsd: 0.005,
        testDeployment: true,
        publicBaseUrl: "https://agent-payment-assurance.apps.grok.bot",
      }),
    ).toThrow(/production hostname/);
  });

  it("signs a CDP JWT without a wallet secret", () => {
    const secret = Buffer.alloc(64, 7).toString("base64");
    const token = cdpJwt({
      apiKeyId: "key-id",
      apiKeySecret: secret,
      method: "POST",
      host: "api.cdp.coinbase.com",
      path: "/platform/v2/x402/settle",
      nowSec: 1_800_000_000,
    });
    expect(token.split(".")).toHaveLength(3);
    expect(token).not.toContain(secret);
  });
});
