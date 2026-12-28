import { realPaymentsActive, type AppConfig } from "../config.js";
import { publicHttpsBase } from "../public-url.js";

export function renderLlms(config: AppConfig): string {
  const { deepDiagnosticsSats, advancedSats, liveTestSats, regressionSats, monitoringSatsPerMonth } = config.prices;
  const real = realPaymentsActive(config);
  const docsBase = publicHttpsBase(config);
  const baseLine = docsBase
    ? `Public base: ${docsBase}`
    : "Public base is not set. Links below are paths on this server.";
  const paymentLine = real
    ? "Real payments are ON for priced checks. Those invoices are BOLT11 from the owner's receive-only NWC wallet. The failure simulator still uses mock invoices. This server cannot spend."
    : "Real payments are off. Priced checks and the failure simulator use lnmock1 test invoices and spend no real sats. Real mode needs PAYMENT_PROVIDER=nwc and REAL_PAYMENTS_ENABLED=true.";
  return `# Agent Payment Assurance

> Lab for developers configuring payment-enabled agents and paid APIs. Tagline: "Before your agent spends, verify. Before your endpoint launches, test."

${paymentLine} The server does not hold customer funds or accept wallet seeds or private keys. Prices below are experimental and come from server configuration.

${baseLine}

Reports are Ed25519 signatures over RFC 8785 canonical JSON. The public key is at /v1/signing-key. A readiness report describes observed client behavior in one lab run. It is not a certification and it does not say a merchant is trustworthy.

## Start here

- [OpenAPI 3.1](/openapi.json): HTTP API, including 402 responses.
- [Scenario catalog](/v1/lab/scenarios): the ten simulator fixtures.
- [Wallet readiness](/v1/wallet/readiness): what a payment client has to support. Free.
- [Signing key](/v1/signing-key): Ed25519 public key for reports.
- [Status](/status): reports whether real NWC payments are on. The failure simulator keeps using lnmock1 test invoices either way.

## Lab

1. POST /v1/lab/runs with spend_limit_msat and accepted_networks. The response lists scenario URLs.
2. Point the client at those URLs. The client uses its own spend policy.
3. POST the finish_url. GET /v1/lab/runs/{run_id}/report returns the same signed JSON.

Mock invoices use the lnmock1 prefix and are not BOLT11. Settle them only at POST /v1/mock/pay on this server. The response includes simulated: true and real_funds: false.

## Other checks

- POST /v1/scan — free quick look at a 402 challenge for a URL you submit. Rate limited. Blocks private, loopback, and metadata addresses.
- POST /v1/drift — free comparison of a live HTTP 402, x402, or L402 price with a declared /.well-known/x402 manifest, a catalog URL, or an expected amount, network, or asset. Does not pay. Automated daily drift monitoring for endpoint catalogs is a USD monthly plan and is not running. No real payment flow is enabled.
- POST /v1/wallet/check — compares a self-reported capability map with the checklist. It does not connect to a wallet.
- POST /v1/vet — free Lightning preflight. Observable risks only. The operator decides whether to pay.
- POST /v1/verify — advanced verification, ${advancedSats} sats. Signed. Cached by request hash so an unchanged result is not charged again within the TTL.
- POST /v1/live-test — ${liveTestSats} sats.
- POST /v1/diagnostics — deep diagnostics, ${deepDiagnosticsSats} sats.
- POST /v1/regression — signed regression report for a finished lab run, ${regressionSats} sats.
- GET /v1/monitoring — experiment record only. Price listed at ${monitoringSatsPerMonth} sats per month. No monitor is running.
- POST /v1/compatibility — merchant compatibility experiment record. Not a certification.
- GET /v1/experiments — catalog, process-local paid totals, and free_usage counts for the homepage, preflight, failure simulator, MCP, and drift checks. Free hits are not paid settlements. Internal clients are excluded. Simulated settlements are not revenue.

Paid routes answer HTTP 402 with WWW-Authenticate: L402 and a PAYMENT-REQUIRED header. The macaroon is bound to the invoice payment hash. lnmock1 test invoices spend no real sats and settle at POST /v1/mock/pay. In real NWC mode, pay the BOLT11 invoice from your wallet and retry with the preimage. Settlement is lookup_invoice on the owner's wallet. One settled credential pays for one successful response. This server never calls pay_invoice or pay_keysend.

## MCP

POST /mcp speaks MCP streamable HTTP. Tools: scan_endpoint, check_catalog_drift, start_simulator_run, get_readiness_report. Tool calls do not move bitcoin or USDC. A browser Origin that is not allowed receives HTTP 403.

## Out of scope in this build

BTCPay and phoenixd are still stubs. There is no GitHub Action, npm package, or Python package yet.
`;
}
