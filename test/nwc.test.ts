import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTestConfig } from "../src/config.js";
import { buildApp } from "../src/build-app.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import { createReceiveOnlyNwc, type ReceiveOnlyNwc } from "../src/payments/nwc-client.js";
import { NwcProvider, assertReceiveOnly, lookupShowsSettled, redactSecrets, spendMethodsPresent } from "../src/payments/nwc.js";
import type { LabServices } from "../src/lab/engine.js";

const BOLT11 =
  "lnbc20u1p3y0x3hpp5743k2g0fsqqxj7n8qzuhns5gmkk4djeejk3wkp64ppevgekvc0jsdqcve5kzar2v9nr5gpqd4hkuetesp5ez2g297jduwc20t6lmqlsg3man0vf2jfd8ar9fh8fhn2g8yttfkqxqy9gcqcqzys9qrsgqrzjqtx3k77yrrav9hye7zar2rtqlfkytl094dsp0ms5majzth6gt7ca6uhdkxl983uywgqqqqlgqqqvx5qqjqrzjqd98kxkpyw0l9tyy8r8q57k7zpy9zjmh6sez752wj6gcumqnj3yxzhdsmg6qq56utgqqqqqqqqqqqeqqjq7jd56882gtxhrjm03c93aacyfy306m4fq0tskf83c0nmet8zc2lxyyg3saz8x6vwcp26xnrlagf9semau3qm2glysp7sv95693fphvsp54l567";
const BOLT11_HASH = "f5636521e98000697a6700b979c288ddad56cb3995a2eb07550872c466ccc3e5";

describe("receive-only NWC", () => {
  it("rejects spend permissions and allows a receive-only method list", () => {
    expect(spendMethodsPresent(["make_invoice", "lookup_invoice", "get_info"])).toEqual([]);
    expect(() => assertReceiveOnly(["make_invoice", "lookup_invoice", "get_info"])).not.toThrow();
    expect(() => assertReceiveOnly(["make_invoice", "lookup_invoice", "pay_invoice"])).toThrow(/receive-only/);
    expect(() => assertReceiveOnly(["make_invoice", "pay_keysend"])).toThrow(/pay_keysend/);
    expect(() => assertReceiveOnly(["get_info"])).toThrow(/make_invoice/);
  });

  it("does not expose spend methods on the client wrapper or in its source", () => {
    const source = readFileSync(new URL("../src/payments/nwc-client.ts", import.meta.url), "utf8");
    for (const banned of ["payInvoice", "pay_invoice", "payKeysend", "pay_keysend", "multiPay", "multi_pay"]) {
      expect(source.includes(banned)).toBe(false);
    }
    const uri = `nostr+walletconnect://${"ab".repeat(32)}?relay=wss://relay.example.com&secret=${"cd".repeat(32)}`;
    const client = createReceiveOnlyNwc(uri);
    expect(Object.keys(client).sort()).toEqual(["close", "getInfo", "lookupInvoice", "makeInvoice"]);
    client.close();
  });

  it("creates a BOLT11 invoice and confirms settlement only through lookup", async () => {
    const calls: string[] = [];
    const preimage = randomBytes(32).toString("hex");
    const paymentHash = createHash("sha256").update(Buffer.from(preimage, "hex")).digest("hex");
    let settled = false;
    const nwc: ReceiveOnlyNwc = {
      async getInfo() {
        calls.push("get_info");
        return { methods: ["get_info", "make_invoice", "lookup_invoice"], network: "mainnet", pubkey: "02" + "ab".repeat(32) };
      },
      async makeInvoice(request) {
        calls.push("make_invoice");
        return {
          invoice: "lnbc1qqqqnotarealbolt11",
          payment_hash: paymentHash,
          amount: request.amount,
          state: "pending",
          expires_at: Math.floor(Date.now() / 1000) + 600,
        };
      },
      async lookupInvoice() {
        calls.push("lookup_invoice");
        return settled
          ? { payment_hash: paymentHash, state: "settled", preimage, settled_at: Math.floor(Date.now() / 1000) }
          : { payment_hash: paymentHash, state: "pending", preimage: "" };
      },
      close() {
        calls.push("close");
      },
    };
    const store = createMemoryStore();
    const services: LabServices = {
      store,
      macaroonRootKey: Buffer.from("22".repeat(32), "hex"),
      signingPrivateKey: Buffer.from("11".repeat(32), "hex"),
      now: () => new Date(),
    };
    const provider = new NwcProvider(services, nwc, { methods: ["get_info", "make_invoice", "lookup_invoice"], network: "mainnet", pubkey: "02" });
    const invoice = await provider.createInvoice({
      service: "live_test",
      amountMsat: 21_000,
      requestHash: "abc",
      baseUrl: "http://127.0.0.1",
      description: "Agent Payment Assurance live_test",
    });
    expect(invoice.invoice.startsWith("lnbc")).toBe(true);
    expect(invoice.paymentHash).toBe(paymentHash);
    expect(invoice.preimage).toBe("");
    expect(invoice.state).toBe("pending");
    expect(await provider.confirmSettlement(invoice, preimage)).toBe(false);
    settled = true;
    expect(await provider.confirmSettlement(invoice, preimage)).toBe(true);
    expect(lookupShowsSettled({ state: "settled", preimage, settled_at: 1, presentedPreimage: preimage, paymentHash })).toBe(true);
    expect(calls).toEqual(["make_invoice", "lookup_invoice", "lookup_invoice"]);
    await expect(provider.settleInvoice()).rejects.toThrow(/cannot settle/);
    await store.close();
  });

  it("rejects a BOLT11 payment hash that does not match the wallet", async () => {
    const nwc: ReceiveOnlyNwc = {
      async getInfo() {
        return { methods: ["make_invoice", "lookup_invoice", "get_info"] };
      },
      async makeInvoice() {
        return { invoice: BOLT11, payment_hash: "ab".repeat(32), amount: 2_000_000, expires_at: Math.floor(Date.now() / 1000) + 60 };
      },
      async lookupInvoice() {
        return { state: "pending" };
      },
      close() {},
    };
    const store = createMemoryStore();
    const provider = new NwcProvider(
      { store, macaroonRootKey: Buffer.from("22".repeat(32), "hex"), signingPrivateKey: Buffer.from("11".repeat(32), "hex"), now: () => new Date() },
      nwc,
      { methods: ["make_invoice", "lookup_invoice", "get_info"], network: "mainnet", pubkey: "02" },
    );
    await expect(
      provider.createInvoice({ service: "live_test", amountMsat: 2_000_000, requestHash: "abc", baseUrl: "", description: "x" }),
    ).rejects.toThrow(/payment hash/);
    expect(BOLT11_HASH).not.toBe("ab".repeat(32));
    await store.close();
  });

  it("serves a real-mode paywall without putting the connection URI in status", async () => {
    const uri = `nostr+walletconnect://${"33".repeat(32)}?relay=wss://relay.example.com&secret=${"44".repeat(32)}`;
    const preimage = randomBytes(32).toString("hex");
    const paymentHash = createHash("sha256").update(Buffer.from(preimage, "hex")).digest("hex");
    let settled = false;
    const nwc: ReceiveOnlyNwc = {
      async getInfo() {
        return { methods: ["get_info", "make_invoice", "lookup_invoice"], network: "mainnet", pubkey: "02" + "cd".repeat(32) };
      },
      async makeInvoice() {
        return { invoice: "lnbc1qqqqnotarealbolt11", payment_hash: paymentHash, amount: 21_000, state: "pending", expires_at: Math.floor(Date.now() / 1000) + 600 };
      },
      async lookupInvoice() {
        return settled
          ? { state: "settled", preimage, settled_at: Math.floor(Date.now() / 1000), payment_hash: paymentHash }
          : { state: "pending", payment_hash: paymentHash };
      },
      close() {},
    };
    const config = createTestConfig({
      paymentProvider: "nwc",
      realPaymentsEnabled: true,
      nwcConnectionUri: uri,
      publicBaseUrl: "http://127.0.0.1:8787",
    });
    const store = createMemoryStore();
    const app = await buildApp({
      config,
      store,
      runtime: { publicBaseUrl: config.publicBaseUrl },
      nwc,
      nwcInfo: { methods: ["get_info", "make_invoice", "lookup_invoice"], network: "mainnet", pubkey: "02" + "cd".repeat(32) },
    });
    const status = await app.inject({ method: "GET", url: "/status" });
    expect(status.json().payments).toMatchObject({ real_payments: true, real_funds: true, paid_endpoints: "nwc", lab_provider: "mock" });
    expect(JSON.stringify(status.json())).not.toContain(uri);
    expect(JSON.stringify(status.json())).not.toContain("44".repeat(32));
    expect(redactSecrets(`failed ${uri}`, uri)).toBe("failed [redacted]");

    const challenge = await app.inject({ method: "POST", url: "/v1/live-test", payload: {} });
    expect(challenge.statusCode).toBe(402);
    expect(challenge.json().simulated).toBe(false);
    expect(challenge.json().real_funds).toBe(true);
    expect(challenge.json().l402.invoice.startsWith("lnbc")).toBe(true);
    expect(challenge.json().l402.payment_hash).toBe(paymentHash);

    const early = await app.inject({
      method: "POST",
      url: "/v1/live-test",
      payload: {},
      headers: { authorization: `L402 ${challenge.json().l402.macaroon}:${preimage}` },
    });
    expect(early.statusCode).toBe(402);

    settled = true;
    const paid = await app.inject({
      method: "POST",
      url: "/v1/live-test",
      payload: {},
      headers: { authorization: `L402 ${challenge.json().l402.macaroon}:${preimage}` },
    });
    expect(paid.statusCode).toBe(200);
    expect(paid.json()).toMatchObject({ provider: "nwc", simulated: false, real_funds: true, preimage_verified: true });
    expect(paid.json().preimage).toBeUndefined();
    await app.close();
    await store.close();
  });

  it("keeps the default process on mock and does not echo a configured URI", async () => {
    const uri = "nostr+walletconnect://secret-should-not-appear";
    const config = createTestConfig({ nwcConnectionUri: uri, publicBaseUrl: "http://127.0.0.1:8787" });
    const store = createMemoryStore();
    const app = await buildApp({ config, store, runtime: { publicBaseUrl: config.publicBaseUrl } });
    const status = await app.inject({ method: "GET", url: "/status" });
    expect(status.json().payments.real_payments).toBe(false);
    expect(status.json().payments.real_funds).toBe(false);
    expect(JSON.stringify(status.json())).not.toContain("secret-should-not-appear");
    const llms = await app.inject({ method: "GET", url: "/llms.txt" });
    expect(llms.body).toContain("Real payments are off");
    await app.close();
    await store.close();
  });
});
