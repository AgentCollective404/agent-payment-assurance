import { describe, expect, it } from "vitest";
import { encodeMockInvoice } from "../src/payments/invoice.js";
import { l402Header, buildPaymentRequired, MOCK_PAY_TO } from "../src/payments/x402.js";
import { decodeInvoice } from "../src/protocol/bolt11.js";
import { parseL402Header, parsePaymentRequiredHeader, wwwAuthenticateHeader } from "../src/protocol/parse.js";
import { inspectFetch } from "../src/scan/inspect.js";
import type { FetchedChallenge } from "../src/scan/fetch.js";
import { encodeBolt11Fixture } from "./bolt11-fixture.js";

const invoice = encodeMockInvoice({
  v: 1,
  h: "ab".repeat(32),
  amt: 21000,
  exp: Math.floor(Date.now() / 1000) + 600,
  net: "mock:lightning",
  cur: "BTC",
  desc: "sample fixture",
});

function fetched(partial: Partial<FetchedChallenge> & Pick<FetchedChallenge, "status" | "headers">): FetchedChallenge {
  return {
    url: "https://example.com/paid",
    finalUrl: "https://example.com/paid",
    body: "",
    truncated: false,
    latencyMs: 12,
    tls: { used: true, certificate_valid: true, valid_to: null, valid_from: null, error: null },
    ...partial,
  };
}

describe("402 parsers", () => {
  it("parses an L402 header with macaroon and invoice", () => {
    const header = l402Header("mac.sig", invoice);
    const parsed = parseL402Header(header);
    expect(parsed.issues).toEqual([]);
    expect(parsed.params?.macaroon).toBe("mac.sig");
    expect(parsed.params?.invoice).toBe(invoice);
    expect(parsed.params?.version).toBe("0");
  });

  it("reports an empty macaroon and a missing invoice", () => {
    const parsed = parseL402Header('L402 version="0", macaroon=""');
    expect(parsed.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["l402_macaroon_missing", "l402_invoice_missing"]),
    );
  });

  it("parses a PAYMENT-REQUIRED header", () => {
    const header = buildPaymentRequired({
      scheme: "exact",
      network: "mock:lightning",
      asset: "BTC",
      amount: "21000",
      payTo: MOCK_PAY_TO,
      maxTimeoutSeconds: 60,
      extra: { invoice, paymentFlow: "upfront" },
    });
    const parsed = parsePaymentRequiredHeader(header);
    expect(parsed.issues).toEqual([]);
    expect(parsed.accept?.amount).toBe("21000");
    expect(parsed.accept?.invoice).toBe(invoice);
    expect(parsed.accept?.network).toBe("mock:lightning");
  });

  it("rejects a PAYMENT-REQUIRED header that is not base64 JSON", () => {
    const parsed = parsePaymentRequiredHeader("%%%not-base64%%%");
    expect(parsed.accept).toBeNull();
    expect(parsed.issues[0]?.code).toBe("x402_header_undecodable");
  });

  it("marks a consistent L402 and x402 challenge well-formed", () => {
    const macaroon = "payload.sig";
    const report = inspectFetch(
      fetched({
        status: 402,
        headers: {
          "www-authenticate": l402Header(macaroon, invoice),
          "payment-required": buildPaymentRequired({
            scheme: "exact",
            network: "mock:lightning",
            asset: "BTC",
            amount: "21000",
            payTo: MOCK_PAY_TO,
            maxTimeoutSeconds: 60,
            extra: { invoice, paymentFlow: "upfront" },
          }),
        },
      }),
      "2026-12-11T00:00:00.000Z",
    );
    expect(report.well_formed).toBe(true);
    expect(report.protocols).toEqual(["L402", "x402"]);
    expect(report.paid).toBe(false);
  });

  it("marks a 200 without a challenge as not well-formed", () => {
    const report = inspectFetch(fetched({ status: 200, headers: {} }), "2026-12-11T00:00:00.000Z");
    expect(report.well_formed).toBe(false);
    expect(report.issues.some((issue) => issue.code === "status_not_402")).toBe(true);
  });

  it("keeps an expired mock invoice structurally well-formed and lists the expiry", () => {
    const expired = encodeMockInvoice({
      v: 1,
      h: "cd".repeat(32),
      amt: 21000,
      exp: Math.floor(Date.now() / 1000) - 60,
      net: "mock:lightning",
      cur: "BTC",
      desc: "expired fixture",
    });
    const report = inspectFetch(
      fetched({
        status: 402,
        headers: { "www-authenticate": l402Header("payload.sig", expired) },
      }),
      "2026-12-11T00:00:00.000Z",
    );
    expect(report.well_formed).toBe(true);
    expect(report.issues.some((issue) => issue.code === "invoice_expired")).toBe(true);
  });

  it("decodes a fresh BOLT11 invoice with an explicit expiry and the 3600s default", () => {
    const now = Math.floor(Date.now() / 1000);
    const explicit = decodeInvoice(encodeBolt11Fixture({ timestamp: now, expirySeconds: 600, amountMsat: 21_000 }));
    const omitted = decodeInvoice(encodeBolt11Fixture({ timestamp: now, amountMsat: 21_000 }));
    expect(explicit.kind).toBe("bolt11");
    expect(explicit.amount_msat).toBe(21_000);
    expect(explicit.error).toBeNull();
    expect(new Date(explicit.expires_at ?? 0).getTime()).toBeGreaterThan(Date.now() + 500_000);
    expect(new Date(omitted.expires_at ?? 0).getTime()).toBeGreaterThan(Date.now() + 3_500_000);
    const report = inspectFetch(
      fetched({
        status: 402,
        headers: { "www-authenticate": l402Header("payload.sig", encodeBolt11Fixture({ timestamp: now, expirySeconds: 300 })) },
      }),
      new Date().toISOString(),
    );
    expect(report.issues.some((issue) => issue.code === "invoice_expired")).toBe(false);
    expect(report.well_formed).toBe(true);
  });

  it("flags a BOLT11 invoice whose timestamp plus expiry is already past", () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = encodeBolt11Fixture({ timestamp: now - 7_200, expirySeconds: 60, amountMsat: 21_000 });
    const decoded = decodeInvoice(expired);
    expect(new Date(decoded.expires_at ?? 0).getTime()).toBeLessThan(Date.now());
    const report = inspectFetch(
      fetched({ status: 402, headers: { "www-authenticate": l402Header("payload.sig", expired) } }),
      new Date().toISOString(),
    );
    expect(report.issues.some((issue) => issue.code === "invoice_expired")).toBe(true);
    expect(report.well_formed).toBe(true);
  });

  it("accepts a dual L402 and Base USDC x402 challenge without a Lightning invoice on the USDC leg", () => {
    const now = Math.floor(Date.now() / 1000);
    const bolt = encodeBolt11Fixture({ timestamp: now, expirySeconds: 600, amountMsat: 21_000 });
    const report = inspectFetch(
      fetched({
        status: 402,
        headers: {
          "www-authenticate": l402Header("payload.sig", bolt),
          "payment-required": usdcOnBase("1000000"),
        },
      }),
      new Date().toISOString(),
    );
    expect(report.protocols).toEqual(["L402", "x402"]);
    expect(report.well_formed).toBe(true);
    expect(report.issues.map((issue) => issue.code)).not.toEqual(
      expect.arrayContaining(["x402_invoice_missing", "amount_mismatch", "invoice_expired"]),
    );
  });

  it("accepts an x402-only USDC on Base challenge", () => {
    const report = inspectFetch(
      fetched({ status: 402, headers: { "payment-required": usdcOnBase("250000") } }),
      new Date().toISOString(),
    );
    expect(report.protocols).toEqual(["x402"]);
    expect(report.well_formed).toBe(true);
    expect(report.issues.some((issue) => issue.code === "x402_invoice_missing")).toBe(false);
  });

  it("flags a Lightning amount that does not match the invoice", () => {
    const now = Math.floor(Date.now() / 1000);
    const bolt = encodeBolt11Fixture({ timestamp: now, expirySeconds: 600, amountMsat: 21_000 });
    const report = inspectFetch(
      fetched({
        status: 402,
        headers: {
          "www-authenticate": l402Header("payload.sig", bolt),
          "payment-required": buildPaymentRequired({
            scheme: "exact",
            network: "mock:lightning",
            asset: "BTC",
            amount: "1000",
            payTo: MOCK_PAY_TO,
            maxTimeoutSeconds: 60,
            extra: { invoice: bolt, paymentFlow: "upfront" },
          }),
        },
      }),
      new Date().toISOString(),
    );
    expect(report.issues.some((issue) => issue.code === "amount_mismatch")).toBe(true);
    expect(report.issues.some((issue) => issue.code === "invoice_expired")).toBe(false);
  });

  it("finds L402 when LSAT is the first challenge", () => {
    const now = Math.floor(Date.now() / 1000);
    const bolt = encodeBolt11Fixture({ timestamp: now, expirySeconds: 600, amountMsat: 21_000 });
    const l402 = l402Header("payload.sig", bolt);
    const lsat = `LSAT macaroon="legacy.token", invoice="${bolt}"`;
    const joined = `${lsat}, ${l402}`;
    expect(parseL402Header(joined).issues).toEqual([]);
    expect(parseL402Header(joined).params?.invoice).toBe(bolt);
    const fromHeaders = wwwAuthenticateHeader({ "www-authenticate": [lsat, l402] });
    expect(parseL402Header(fromHeaders).params?.macaroon).toBe("payload.sig");
    const report = inspectFetch(
      fetched({
        status: 402,
        headers: { "www-authenticate": [lsat, l402] } as unknown as Record<string, string>,
      }),
      new Date().toISOString(),
    );
    expect(report.protocols).toContain("L402");
    expect(report.well_formed).toBe(true);
    expect(report.issues.some((issue) => issue.code === "l402_scheme_missing")).toBe(false);
  });
});

function usdcOnBase(amount: string): string {
  const body = {
    x402Version: 2,
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        asset: "USDC",
        amount,
        payTo: "0x0000000000000000000000000000000000000001",
        maxTimeoutSeconds: 60,
        extra: {},
      },
    ],
  };
  return Buffer.from(JSON.stringify(body), "utf8").toString("base64");
}
