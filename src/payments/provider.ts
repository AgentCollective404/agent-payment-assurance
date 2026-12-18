import type { InvoiceRecord } from "../db/types.js";
import { mintPaywallInvoice, settleMockInvoice, type LabServices } from "../lab/engine.js";

export type PaywallInvoiceInput = {
  service: string;
  amountMsat: number;
  requestHash: string;
  baseUrl: string;
  description: string;
};

export type SettleInput = {
  invoice: string;
  runId?: string;
  scenario?: string;
};

export type InvoiceLookup = {
  paymentHash: string;
  state: InvoiceRecord["state"];
  amountMsat: number;
  network: string;
  currency: string;
  expiresAt: string;
  service: string;
};

/**
 * What a settlement backend must do. Real adapters stay disabled.
 * MockProvider is the only implementation that can create or settle invoices.
 */
export interface PaymentProvider {
  readonly id: "mock" | "btcpay" | "phoenixd" | "nwc";
  readonly enabled: boolean;
  readonly network: "mock" | "testnet" | "mainnet" | "unconfigured";
  createInvoice(input: PaywallInvoiceInput): Promise<InvoiceRecord>;
  lookupInvoice(paymentHash: string): Promise<InvoiceLookup | null>;
  settleInvoice(input: SettleInput): Promise<Record<string, unknown>>;
}

export class MockProvider implements PaymentProvider {
  readonly id = "mock" as const;
  readonly enabled = true;
  readonly network = "mock" as const;

  constructor(private readonly services: LabServices) {}

  createInvoice(input: PaywallInvoiceInput): Promise<InvoiceRecord> {
    return mintPaywallInvoice(this.services, input);
  }

  async lookupInvoice(paymentHash: string): Promise<InvoiceLookup | null> {
    const invoice = await this.services.store.getInvoice(paymentHash);
    if (!invoice) return null;
    return {
      paymentHash: invoice.paymentHash,
      state: invoice.state,
      amountMsat: invoice.amountMsat,
      network: invoice.network,
      currency: invoice.currency,
      expiresAt: invoice.expiresAt,
      service: invoice.service,
    };
  }

  settleInvoice(input: SettleInput): Promise<Record<string, unknown>> {
    return settleMockInvoice(this.services, input);
  }
}
