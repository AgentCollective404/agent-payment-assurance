import { NWCClient } from "@getalby/sdk/nwc";

/**
 * Receive-only view of an NWC connection.
 * This object intentionally has no spend methods.
 */
export type ReceiveOnlyNwc = {
  getInfo(): Promise<{ methods: string[]; network?: string; pubkey?: string }>;
  makeInvoice(request: { amount: number; description?: string; expiry?: number }): Promise<{
    invoice: string;
    payment_hash: string;
    amount?: number;
    preimage?: string;
    state?: string;
    expires_at?: number;
    settled_at?: number;
  }>;
  lookupInvoice(request: { payment_hash: string }): Promise<{
    invoice?: string;
    payment_hash?: string;
    amount?: number;
    preimage?: string;
    state?: string;
    expires_at?: number;
    settled_at?: number;
  }>;
  close(): void;
};

export function createReceiveOnlyNwc(connectionUri: string): ReceiveOnlyNwc {
  const client = new NWCClient({ nostrWalletConnectUrl: connectionUri });
  return {
    async getInfo() {
      const info = await client.getInfo();
      return { methods: [...info.methods], network: info.network, pubkey: info.pubkey };
    },
    async makeInvoice(request) {
      const result = await client.makeInvoice({
        amount: request.amount,
        ...(request.description ? { description: request.description } : {}),
        ...(request.expiry ? { expiry: request.expiry } : {}),
      });
      return {
        invoice: result.invoice,
        payment_hash: result.payment_hash,
        amount: result.amount,
        preimage: result.preimage,
        state: result.state,
        expires_at: result.expires_at,
        settled_at: result.settled_at,
      };
    },
    async lookupInvoice(request) {
      const result = await client.lookupInvoice({ payment_hash: request.payment_hash });
      return {
        invoice: result.invoice,
        payment_hash: result.payment_hash,
        amount: result.amount,
        preimage: result.preimage,
        state: result.state,
        expires_at: result.expires_at,
        settled_at: result.settled_at,
      };
    },
    close() {
      client.close();
    },
  };
}
