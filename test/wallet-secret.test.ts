import { describe, expect, it } from "vitest";
import { containsWalletSecret } from "../src/http/errors.js";
import { testApp } from "./helpers.js";

const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("wallet secret detection", () => {
  it("rejects secret key names in any common spelling, including nested values", () => {
    expect(containsWalletSecret({ mnemonic: "abandon abandon abandon" })).toBe(true);
    expect(containsWalletSecret({ privateKey: "not-a-real-key" })).toBe(true);
    expect(containsWalletSecret({ "private-key": "not-a-real-key" })).toBe(true);
    expect(containsWalletSecret({ wallet_seed: "" })).toBe(true);
    expect(containsWalletSecret({ SeedPhrase: "short" })).toBe(true);
    expect(containsWalletSecret({ outer: { inner: [{ nodeSeed: "x" }] } })).toBe(true);
    expect(containsWalletSecret({ wrapped: JSON.stringify({ xprv: "hidden" }) })).toBe(true);
  });

  it("rejects seed phrases, extended keys, hex keys, WIF, and NWC URIs in values", () => {
    expect(containsWalletSecret({ note: PHRASE })).toBe(true);
    expect(containsWalletSecret({ backup: `prefix ${PHRASE} suffix` })).toBe(true);
    expect(containsWalletSecret({ backup: "xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2n" })).toBe(true);
    expect(containsWalletSecret({ data: "ab".repeat(32) })).toBe(true);
    expect(containsWalletSecret({ data: `0x${"cd".repeat(32)}` })).toBe(true);
    expect(containsWalletSecret({ blob: `5${"1".repeat(50)}` })).toBe(true);
    expect(containsWalletSecret({ link: "nostr+walletconnect://ab?relay=wss://relay.example&secret=cd" })).toBe(true);
  });

  it("allows lab payloads, invoices, urls, signatures, and the readiness flag", () => {
    expect(containsWalletSecret({ url: "http://127.0.0.1:9/secret" })).toBe(false);
    expect(containsWalletSecret({ url: "https://example.com/paid" })).toBe(false);
    expect(containsWalletSecret({ invoice: "lnmock1not-real" })).toBe(false);
    expect(containsWalletSecret({ withholds_wallet_secrets: true, pays_only_on_402: true })).toBe(false);
    expect(containsWalletSecret({ label: "abandon abandon abandon" })).toBe(false);
    expect(containsWalletSecret({ signature: { value: "ab".repeat(64) } })).toBe(false);
    expect(
      containsWalletSecret({
        spend_limit_msat: 100_000,
        accepted_networks: ["mock:lightning"],
        label: "lab run",
      }),
    ).toBe(false);
  });

  it("rejects a nested wallet secret on a paid route", async () => {
    const harness = await testApp();
    const response = await harness.app.inject({
      method: "POST",
      url: "/v1/live-test",
      payload: { meta: { comment: PHRASE } },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().title).toBe("Wallet secret rejected");
    const allowed = await harness.app.inject({
      method: "POST",
      url: "/v1/wallet/check",
      payload: { withholds_wallet_secrets: true, pays_only_on_402: true },
    });
    expect(allowed.statusCode).toBe(200);
    await harness.close();
  });
});
