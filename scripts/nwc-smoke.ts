/**
 * Owner-only smoke test. Creates one 21-sat BOLT11 invoice on the receive-only
 * NWC wallet and polls lookup_invoice. It is not part of npm test or server start.
 *
 * Required env:
 *   PAYMENT_PROVIDER=nwc
 *   REAL_PAYMENTS_ENABLED=true
 *   NWC_CONNECTION_URI=nostr+walletconnect://...
 */
import { createReceiveOnlyNwc } from "../src/payments/nwc-client.js";
import { assertReceiveOnly, redactSecrets } from "../src/payments/nwc.js";

const provider = process.env.PAYMENT_PROVIDER;
const real = ["1", "true", "yes", "on"].includes((process.env.REAL_PAYMENTS_ENABLED ?? "").toLowerCase());
const uri = process.env.NWC_CONNECTION_URI;

if (provider !== "nwc" || !real || !uri) {
  console.error(
    "Refusing to run. Set PAYMENT_PROVIDER=nwc, REAL_PAYMENTS_ENABLED=true, and NWC_CONNECTION_URI. This script creates a real 21-sat invoice and does not run automatically.",
  );
  process.exit(1);
}

const amountMsat = 21_000;
const client = createReceiveOnlyNwc(uri);

try {
  const info = await client.getInfo();
  assertReceiveOnly(info.methods);
  const created = await client.makeInvoice({
    amount: amountMsat,
    description: "Agent Payment Assurance NWC smoke test",
    expiry: 600,
  });
  console.log(`payment_hash=${created.payment_hash}`);
  console.log(`amount_msat=${amountMsat}`);
  console.log(`invoice=${created.invoice}`);
  console.log("Pay this invoice from your wallet. Polling lookup_invoice for up to 60 seconds.");
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const lookedUp = await client.lookupInvoice({ payment_hash: created.payment_hash });
    const settled =
      lookedUp.state === "settled" ||
      (lookedUp.settled_at ?? 0) > 0 ||
      /^[0-9a-fA-F]{64}$/.test(lookedUp.preimage ?? "");
    if (settled) {
      console.log("settled=true");
      process.exit(0);
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  console.log("settled=false");
  process.exit(2);
} catch (error) {
  const message = error instanceof Error ? error.message : "NWC smoke test failed.";
  console.error(redactSecrets(message, uri));
  process.exit(1);
} finally {
  client.close();
}
