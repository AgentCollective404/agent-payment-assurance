import { describe, expect, it } from "vitest";
import { decodeMockInvoice } from "../src/payments/invoice.js";
import { DisabledPaymentAdapter } from "../src/payments/disabled-providers.js";
import { ProviderDisabledError } from "../src/http/errors.js";
import { verifyDocument, publicKeyOf } from "../src/reports/signing.js";
import { testApp } from "./helpers.js";

describe("mock paywall", () => {
  it("requires a mock L402 payment and rejects reuse and a bad preimage", async () => {
    const harness = await testApp();
    const first = await harness.app.inject({ method: "POST", url: "/v1/live-test", payload: {} });
    expect(first.statusCode).toBe(402);
    expect(first.headers["www-authenticate"]).toContain("L402");
    expect(String(first.headers["payment-required"] ?? "").length).toBeGreaterThan(10);
    const body = first.json();
    expect(body.simulated).toBe(true);
    expect(body.real_funds).toBe(false);
    expect(body.l402.amount_msat).toBe("21000");
    const invoice = decodeMockInvoice(body.l402.invoice);
    expect(invoice?.amt).toBe(21000);
    expect(invoice?.net).toBe("mock:lightning");

    const paid = await harness.app.inject({
      method: "POST",
      url: "/v1/mock/pay",
      payload: { invoice: body.l402.invoice },
    });
    expect(paid.statusCode).toBe(200);
    const preimage = paid.json().preimage as string;
    expect(paid.json().real_funds).toBe(false);
    expect(JSON.stringify(paid.json())).not.toContain(body.l402.macaroon);

    const authed = await harness.app.inject({
      method: "POST",
      url: "/v1/live-test",
      payload: {},
      headers: { authorization: `L402 ${body.l402.macaroon}:${preimage}` },
    });
    expect(authed.statusCode).toBe(200);
    const report = authed.json();
    expect(report.simulated).toBe(true);
    expect(report.provider).toBe("mock");
    expect(report.preimage).toBeUndefined();
    const publicKey = await publicKeyOf(harness.config.signingPrivateKey);
    expect((await verifyDocument(report, publicKey)).valid).toBe(true);

    const replay = await harness.app.inject({
      method: "POST",
      url: "/v1/live-test",
      payload: {},
      headers: { authorization: `L402 ${body.l402.macaroon}:${preimage}` },
    });
    expect(replay.statusCode).toBe(401);

    const again = await harness.app.inject({ method: "POST", url: "/v1/live-test", payload: {} });
    const bad = await harness.app.inject({
      method: "POST",
      url: "/v1/live-test",
      payload: {},
      headers: { authorization: `L402 ${again.json().l402.macaroon}:${"00".repeat(32)}` },
    });
    expect(bad.statusCode).toBe(401);
    await harness.close();
  });

  it("prices diagnostics at 250 sats and advanced verification at 10 sats", async () => {
    const harness = await testApp();
    const diagnostics = await harness.app.inject({
      method: "POST",
      url: "/v1/diagnostics",
      payload: { url: "https://example.com/paid" },
    });
    expect(diagnostics.statusCode).toBe(402);
    expect(diagnostics.json().l402.amount_msat).toBe("250000");
    const advanced = await harness.app.inject({
      method: "POST",
      url: "/v1/verify",
      payload: { url: "https://example.com/paid" },
    });
    expect(advanced.statusCode).toBe(402);
    expect(advanced.json().l402.amount_msat).toBe("10000");
    await harness.close();
  });

  it("refuses a wallet seed in a request body", async () => {
    const harness = await testApp();
    const response = await harness.app.inject({
      method: "POST",
      url: "/v1/live-test",
      payload: { mnemonic: "abandon abandon abandon" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().title).toBe("Wallet secret rejected");
    await harness.close();
  });

  it("disabled adapters throw and do not describe a live call", async () => {
    const phoenix = new DisabledPaymentAdapter("phoenixd", { url: "https://payments.example", password: "limited" });
    await expect(phoenix.createInvoice()).rejects.toBeInstanceOf(ProviderDisabledError);
    expect(phoenix.enabled).toBe(false);
    expect(phoenix.reservedFieldCount()).toBe(2);
  });
});
