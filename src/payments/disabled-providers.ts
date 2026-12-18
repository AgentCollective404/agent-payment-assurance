import { ProviderDisabledError } from "../http/errors.js";

/**
 * Reserved credentials for a future BTCPay Greenfield adapter.
 * This object never opens a connection. No request path is called.
 */
export type BtcpayReservedConfig = {
  url?: string;
  apiKey?: string;
  storeId?: string;
};

export type PhoenixdReservedConfig = {
  url?: string;
  password?: string;
};

export type DisabledProviderId = "btcpay" | "phoenixd";

export class DisabledPaymentAdapter {
  readonly enabled = false as const;
  readonly network = "unconfigured" as const;

  constructor(
    readonly id: DisabledProviderId,
    private readonly reserved: BtcpayReservedConfig | PhoenixdReservedConfig,
  ) {}

  /** Present only so a future adapter can read operator config. Never logged. */
  reservedFieldCount(): number {
    return Object.values(this.reserved).filter((value) => typeof value === "string" && value.length > 0).length;
  }

  createInvoice(): Promise<never> {
    return Promise.reject(new ProviderDisabledError(this.id));
  }

  lookupInvoice(): Promise<never> {
    return Promise.reject(new ProviderDisabledError(this.id));
  }

  settleInvoice(): Promise<never> {
    return Promise.reject(new ProviderDisabledError(this.id));
  }
}
