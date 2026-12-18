import type { InvoiceRecord } from "../db/types.js";
import type { LabServices } from "../lab/engine.js";
import { looksLikeBolt11, paymentHashOfPreimage } from "./invoice.js";
import { mintMacaroon } from "./macaroon.js";
import { decodeInvoice } from "../protocol/bolt11.js";
import type { PaywallInvoiceInput, PaymentProvider } from "./provider.js";
import type { ReceiveOnlyNwc } from "./nwc-client.js";

export const SPEND_METHODS = ["pay_invoice", "pay_keysend", "multi_pay_invoice", "multi_pay_keysend"] as const;

export class ReceiveOnlyViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReceiveOnlyViolation";
  }
}

export function spendMethodsPresent(methods: readonly string[]): string[] {
  return methods.filter((method) => method.startsWith("pay_") || (SPEND_METHODS as readonly string[]).includes(method));
}

/** Refuse a connection that can spend, or that cannot create and look up invoices. */
export function assertReceiveOnly(methods: readonly string[]): void {
  const spend = spendMethodsPresent(methods);
  if (spend.length > 0) {
    throw new ReceiveOnlyViolation(
      `This NWC connection can spend (${spend.join(", ")}). Refusing to start in real mode. Create a receive-only connection that allows only make_invoice, lookup_invoice, and get_info.`,
    );
  }
  const missing = ["make_invoice", "lookup_invoice"].filter((method) => !methods.includes(method));
  if (missing.length > 0) {
    throw new ReceiveOnlyViolation(
      `This NWC connection cannot receive (${missing.join(", ")} missing). It needs make_invoice and lookup_invoice, plus get_info for the startup check.`,
    );
  }
}

export function redactSecrets(text: string, secret?: string | null): string {
  let out = text;
  if (secret && secret.length > 0) out = out.split(secret).join("[redacted]");
  out = out.replace(/secret=[0-9a-zA-Z]+/g, "secret=[redacted]");
  out = out.replace(/nsec1[0-9a-z]+/gi, "[redacted]");
  return out;
}

export function lookupShowsSettled(input: {
  state?: string;
  preimage?: string;
  settled_at?: number;
  presentedPreimage: string;
  paymentHash: string;
}): boolean {
  if (paymentHashOfPreimage(input.presentedPreimage) !== input.paymentHash.toLowerCase()) return false;
  const walletPreimage = normalizePreimage(input.preimage);
  if (walletPreimage && walletPreimage !== input.presentedPreimage.toLowerCase()) return false;
  const settledState = input.state === "settled" || (typeof input.settled_at === "number" && input.settled_at > 0);
  const preimageConfirms = walletPreimage === input.presentedPreimage.toLowerCase() && walletPreimage.length === 64;
  return settledState || preimageConfirms;
}

function normalizePreimage(value: string | undefined): string {
  if (!value || !/^[0-9a-fA-F]{64}$/.test(value)) return "";
  return value.toLowerCase();
}

export type NwcWalletInfo = { methods: string[]; network: string; pubkey: string };

export class NwcProvider implements PaymentProvider {
  readonly id = "nwc" as const;
  readonly enabled = true;
  readonly network: "mainnet" | "testnet";

  constructor(
    private readonly services: LabServices,
    private readonly nwc: ReceiveOnlyNwc,
    readonly info: NwcWalletInfo,
  ) {
    this.network = info.network === "mainnet" ? "mainnet" : "testnet";
  }

  async createInvoice(input: PaywallInvoiceInput): Promise<InvoiceRecord> {
    const existing = await this.services.store.findLatestInvoice({
      service: input.service,
      requestHash: input.requestHash,
      state: "pending",
    });
    if (existing && existing.invoice.startsWith("ln") && new Date(existing.expiresAt).getTime() > this.services.now().getTime()) {
      return existing;
    }
    const created = await this.nwc.makeInvoice({
      amount: input.amountMsat,
      description: input.description,
      expiry: 600,
    });
    if (!looksLikeBolt11(created.invoice)) {
      throw new Error("The wallet did not return a BOLT11 invoice.");
    }
    const paymentHash = created.payment_hash.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(paymentHash)) {
      throw new Error("The wallet did not return a payment hash.");
    }
    const decoded = decodeInvoice(created.invoice);
    if (decoded.payment_hash && decoded.payment_hash.toLowerCase() !== paymentHash) {
      throw new Error("The BOLT11 payment hash does not match the NWC payment hash.");
    }
    if (decoded.amount_msat !== null && decoded.amount_msat !== input.amountMsat) {
      throw new Error("The BOLT11 amount does not match the requested amount.");
    }
    const expiresAt = invoiceExpiry(created.expires_at, this.services.now());
    const caveats = [
      `service=${input.service}`,
      `expires=${new Date(this.services.now().getTime() + 60 * 60 * 1000).toISOString()}`,
      `request_sha256=${input.requestHash}`,
    ];
    const macaroon = mintMacaroon(
      { v: 0, payment_hash: paymentHash, caveats, iat: this.services.now().toISOString() },
      this.services.macaroonRootKey,
    );
    const record: InvoiceRecord = {
      paymentHash,
      preimage: "",
      runId: null,
      scenario: null,
      step: "paywall",
      service: input.service,
      amountMsat: input.amountMsat,
      network: this.info.network || "mainnet",
      currency: "BTC",
      invoice: created.invoice,
      macaroon,
      caveats,
      requestHash: input.requestHash,
      expiresAt: expiresAt.toISOString(),
      state: "pending",
      settledAt: null,
      usesRemaining: 1,
      createdAt: this.services.now().toISOString(),
    };
    await this.services.store.insertInvoice(record);
    return record;
  }

  /** Confirms settlement with lookup_invoice. Does not settle the invoice itself. */
  async confirmSettlement(invoice: InvoiceRecord, presentedPreimage: string): Promise<boolean> {
    const lookedUp = await this.nwc.lookupInvoice({ payment_hash: invoice.paymentHash });
    const settled = lookupShowsSettled({
      state: lookedUp.state,
      preimage: lookedUp.preimage,
      settled_at: lookedUp.settled_at,
      presentedPreimage,
      paymentHash: invoice.paymentHash,
    });
    if (!settled) return false;
    await this.services.store.markSettled(invoice.paymentHash, this.services.now().toISOString(), presentedPreimage.toLowerCase());
    return true;
  }

  lookupInvoice(): Promise<never> {
    return Promise.reject(new Error("Use confirmSettlement. This provider does not expose a local settle."));
  }

  settleInvoice(): Promise<never> {
    return Promise.reject(new Error("This NWC adapter cannot settle an invoice. The payer's wallet pays the BOLT11 invoice."));
  }
}

function invoiceExpiry(expiresAt: number | undefined, now: Date): Date {
  if (typeof expiresAt === "number" && expiresAt > 0) {
    const millis = expiresAt > 10_000_000_000 ? expiresAt : expiresAt * 1000;
    return new Date(millis);
  }
  return new Date(now.getTime() + 10 * 60 * 1000);
}
