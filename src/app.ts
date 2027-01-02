import type { Server } from "node:http";
import Fastify from "fastify";
import { buildApp } from "./build-app.js";
import { assertNoWalletSecrets, loadConfig, realPaymentsActive } from "./config.js";
import { createStore } from "./db/create-store.js";
import { createReceiveOnlyNwc, type ReceiveOnlyNwc } from "./payments/nwc-client.js";
import { assertReceiveOnly, redactSecrets, type NwcWalletInfo } from "./payments/nwc.js";

// This file is the hosted entry. The runtime replaces http.Server.listen while
// this module loads, and that replacement does not emit "listening". Fastify's
// listen() waits for that event, so awaiting it never finishes and the proxy
// never gets a server. Bind the raw server after ready(), and continue if the
// runtime swallowed the call.

if (typeof Fastify !== "function") {
  throw new Error("Fastify failed to load.");
}

assertNoWalletSecrets(process.env);
const config = loadConfig(process.env);
const { assertX402Startup } = await import("./payments/x402-base.js");
try {
  assertX402Startup({
    enabled: config.x402.enabled,
    network: config.x402.network,
    payTo: config.x402.payTo,
    approvedPayTo: config.x402.approvedPayTo,
    realPaymentsEnabled: config.realPaymentsEnabled,
    mainnetApproved: config.x402.mainnetApproved,
    verifyPriceUsd: config.x402.verifyPriceUsd,
    priceCeilingUsd: config.x402.priceCeilingUsd,
    facilitatorUrl: process.env.X402_FACILITATOR_URL ?? null,
    walletSecret: process.env.CDP_WALLET_SECRET ?? null,
    testDeployment: config.x402.testDeployment,
    publicBaseUrl: config.publicBaseUrl,
  });
  if (config.x402.enabled && config.x402.facilitator === "cdp") {
    if (!process.env.CDP_API_KEY_ID || !process.env.CDP_API_KEY_SECRET) {
      console.error("CDP facilitator mode needs CDP_API_KEY_ID and CDP_API_KEY_SECRET. Refusing to start.");
      process.exit(1);
    }
  }
  if (config.x402.enabled && config.realPaymentsEnabled && config.keySource === "ephemeral") {
    console.error("Paid mode needs a persistent report signing key. Set REPORT_SIGNING_PRIVATE_KEY_HEX and MACAROON_ROOT_KEY_HEX.");
    process.exit(1);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "x402 startup refused.");
  process.exit(1);
}
const store = await createStore(config);

let nwc: ReceiveOnlyNwc | undefined;
let nwcInfo: NwcWalletInfo | undefined;

if (config.realPaymentsEnabled && config.paymentProvider !== "nwc") {
  console.error(
    "REAL_PAYMENTS_ENABLED is true but PAYMENT_PROVIDER is not nwc. Refusing to start. Real mode needs both PAYMENT_PROVIDER=nwc and REAL_PAYMENTS_ENABLED=true.",
  );
  process.exit(1);
}
if (config.paymentProvider === "nwc" && !config.realPaymentsEnabled) {
  console.warn("PAYMENT_PROVIDER=nwc but REAL_PAYMENTS_ENABLED is not true. Paid routes stay on the mock provider.");
}

if (realPaymentsActive(config)) {
  const uri = config.nwcConnectionUri;
  if (!uri) {
    console.error("Real NWC mode needs NWC_CONNECTION_URI. Refusing to start.");
    process.exit(1);
  }
  try {
    const client = createReceiveOnlyNwc(uri);
    const info = await client.getInfo();
    assertReceiveOnly(info.methods);
    nwc = client;
    nwcInfo = {
      methods: info.methods,
      network: info.network ?? "mainnet",
      pubkey: info.pubkey ?? "",
    };
    console.warn(
      `NWC receive-only connection accepted. network=${nwcInfo.network} methods=${info.methods.join(",")}`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "NWC startup failed.";
    console.error(redactSecrets(message, uri));
    process.exit(1);
  }
}

const app = await buildApp({
  config,
  store,
  ...(nwc && nwcInfo ? { nwc, nwcInfo } : {}),
});

const shutdown = async (): Promise<void> => {
  nwc?.close();
  await app.close();
  await store.close();
};

process.on("SIGINT", () => {
  void shutdown().then(() => process.exit(0));
});
process.on("SIGTERM", () => {
  void shutdown().then(() => process.exit(0));
});

// In production a loopback bind accepts local checks and refuses the host's proxy.
const loopback = config.host === "127.0.0.1" || config.host === "localhost" || config.host === "::1";
const listenHost = process.env.NODE_ENV === "production" && loopback ? "0.0.0.0" : config.host;
await app.ready();
const outcome = await bindRawServer(app.server, { port: config.port, host: listenHost });
const real = realPaymentsActive(config);
app.log.info(
  { outcome, host: listenHost, port: config.port, real_funds: real, provider: real ? "nwc" : "mock" },
  "Agent Payment Assurance listening",
);

function bindRawServer(server: Server, options: { port: number; host: string }): Promise<"bound" | "captured"> {
  return new Promise((resolve, reject) => {
    const onListening = (): void => {
      cleanup();
      resolve("bound");
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve("captured");
    }, 100);
    function cleanup(): void {
      clearTimeout(timer);
      server.removeListener("listening", onListening);
      server.removeListener("error", onError);
    }
    server.once("listening", onListening);
    server.once("error", onError);
    server.listen(options);
  });
}
