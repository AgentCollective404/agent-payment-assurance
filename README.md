# Agent Assurance

Version 4.1. Check whether an API or tool result can be trusted before your agent acts on it. Payment preflight, catalog drift, and the failure lab are features of that trust check.

The live lab is `https://agent-payment-assurance.apps.grok.bot`.

## Install as an agent skill

```bash
npx skills add AgentCollective404/agent-payment-assurance
```

See [`SKILL.md`](SKILL.md) for when to trigger the skill, the free `/v1/vet` preflight, remote MCP, and the mock 402 lab.

This is a developer tool for people configuring payment-enabled agents and paid HTTP APIs. It is a controlled lab for L402-style and x402-style HTTP 402 challenges. It is not a tip jar and it does not hold funds.

## What is mocked

The default process does not move bitcoin. `GET /status` then reports `real_payments: false`, `real_funds: false`, and `lab_provider: "mock"`.

- The failure simulator always uses `lnmock1` invoices. They are not BOLT11. Settle them only at `POST /v1/mock/pay`.
- Paid routes use that same mock paywall unless real mode is on.
- BTCPay and phoenixd are still stubs and are not called.
- The lab never asks for a wallet seed, mnemonic, or node private key. If a request body contains one of those field names, it is rejected.
- Endpoint scans are real HTTP GETs of a URL the caller submits. The lab does not pay the URL it scans.
- Readiness reports describe one observed run. They are not certifications, and they do not say a merchant is trustworthy.
- There is no seeded traffic and no sample customers. `GET /v1/experiments` includes process-local `free_usage` counts for the homepage, free preflight, failure simulator, and MCP. Those counts store no visitor identity, exclude internal clients, and are separate from paid settlement totals.
- `GET /v1/experiments` also includes process-local `failures` counts by category (`dns_failed`, `timeout`, `tls_error`, `unreachable`). Those counts store no URLs, IP addresses, or payloads, and they omit `x-tavern-internal` and `x-tavern-test` traffic.

## Real payments (owner's NWC wallet)

Real mode is off unless both of these are set. Payments go to the wallet behind the connection. This server never spends.

```bash
PAYMENT_PROVIDER=nwc
REAL_PAYMENTS_ENABLED=true
NWC_CONNECTION_URI=nostr+walletconnect://<pubkey>?relay=wss://...&secret=<hex>
```

`NWC_CONNECTION_URI` is a secret. It is not logged, not written into `/status`, and not returned by the API. Use a receive-only NWC connection. On startup the server calls `get_info`. If that connection lists `pay_invoice`, `pay_keysend`, or any other `pay_*` method, the process refuses to start and tells you to create a receive-only connection.

The adapter calls only `get_info`, `make_invoice`, and `lookup_invoice`. Paid routes then issue the wallet's BOLT11 invoice. The L402 macaroon is bound to that payment hash. The payer pays from their own wallet and retries with the preimage. This server confirms settlement with `lookup_invoice` (a matching preimage or a settled state). The failure simulator stays on mock.

`npm run nwc:smoke` creates one 21-sat invoice and polls for up to 60 seconds. It does not run from `npm test` or `npm start`. Run it only when the three variables above are set.

## Setup

Node.js 22 or newer.

```bash
npm install
npm test
npm run demo
npm run dev
```

`npm run dev` listens on `0.0.0.0:8787` unless `HOST` and `PORT` are set. `npm run demo` starts a temporary server, runs the reference client through all 10 scenarios, and prints a signed readiness report. The reference client is `src/client/sample-agent.ts`. It only settles `lnmock1` invoices.

The sample setup needs no secrets and no wallet. `PAYMENT_PROVIDER` defaults to `mock`. If the process cannot write `data/`, or the SQLite addon cannot be loaded, it keeps the records and the report-signing key in memory for that process. Scenario links are paths on this server unless `PUBLIC_BASE_URL` is set. When `NODE_ENV=production` and `PUBLIC_BASE_URL` is unset, public docs use `https://agent-payment-assurance.apps.grok.bot`. Do not build those links from the Host header.

A local SQLite file is created at `data/tavern.sqlite` when `DATABASE_URL` is unset. Tests use an in-memory database. Set `DATABASE_URL=postgres://...` to use Postgres. The Postgres schema is in `src/db/schema.pg.ts` and `src/db/sql.ts`. This workspace verifies the SQLite path.

Copy `.env.example` if you want to change ports or prices. Report-signing and macaroon keys are generated into `data/dev-keys.json` on first boot when the env vars are absent. Those keys sign reports and macaroons. They are not Bitcoin keys. `data/` is gitignored.

## Architecture

```text
HTTP client or MCP client
        |
        v
Fastify routes  ---- SSRF guard ---- outbound GET (scan, vet, diagnostics)
        |
        +-- lab scenarios (10 fixtures, event log, grader)
        +-- L402-style paywall (diagnostics, vetting, live test)
        |
        v
MockProvider  --->  SQLite or Postgres (Drizzle)
        |
        v
Ed25519 signature over RFC 8785 canonical JSON
```

| Piece | Role |
| --- | --- |
| `src/lab/engine.ts` | Scenario state machine and readiness reports |
| `src/simulator/grader.ts` | Pure pass/fail rules for the 10 scenarios |
| `src/payments/provider.ts` | `PaymentProvider` and `MockProvider` |
| `src/payments/nwc.ts` | Receive-only NWC adapter |
| `src/payments/disabled-providers.ts` | BTCPay and phoenixd stubs |
| `src/scan/ssrf.ts` | Blocks private, loopback, link-local, and metadata targets |
| `src/reports/signing.ts` | Ed25519 signatures, public key at `/v1/signing-key` |
| `src/mcp/http.ts` | MCP streamable HTTP at `/mcp` |
| `src/client/sample-agent.ts` | Reference client used by `npm run demo` |
| `src/extensions.ts` | Empty slots for later phases |

The lab records HTTP behavior. It does not read the client's source. A passing check means the event log matched the rubric in `GET /v1/lab/scenarios`.

Paid product routes use one credential per successful response. The credential is an HMAC macaroon in the L402 `WWW-Authenticate` header (`macaroon` and `token` carry the same value) plus a `PAYMENT-REQUIRED` header. That header is base64 JSON with `x402Version: 2` and an `accepts` array. Amounts are millisatoshis as decimal strings. This is a documented subset, not a full x402 facilitator: there is no description-hash binding and no external settle call.

Retry a paid route with `Authorization: L402 <macaroon>:<preimage>`. `PAYMENT-SIGNATURE` is also accepted when it is base64 JSON of `{ "token", "preimage" }`.

## API

Discovery:

- `GET /` HTML, or JSON when `Accept` is `application/json` without `text/html`
- `GET /llms.txt`
- `GET /openapi.json`
- `GET /status`
- `GET /v1/signing-key` and `GET /.well-known/jwks.json`
- `POST /v1/reports/verify`

Free:

- `GET /v1/wallet/readiness` and `POST /v1/wallet/check` (self-reported; it does not open a wallet)
- `POST /v1/scan` with `{ "url" }`
- `POST /v1/drift` with `{ "url" }` and optional `expected_amount`, `expected_network`, `expected_asset`, or `catalog_url`. Free. It compares a live HTTP 402 price with a declared `/.well-known/x402` manifest or expected terms and does not pay. Automated daily drift monitoring is a USD monthly plan and is not running.
- `GET /v1/lab/scenarios`
- `POST /v1/lab/runs` then exercise the returned URLs, then `POST /v1/lab/runs/{id}/finish`

Mock paywall, experimental prices from config (defaults in sats):

| Route | Default |
| --- | --- |
| `POST /v1/vet` preflight | 0 |
| `POST /v1/verify` advanced verification | 10 |
| `POST /v1/live-test` | 21 |
| `POST /v1/diagnostics` | 250 |
| `POST /v1/regression` | 500 |
| Monitoring experiment, not running | 5000 / month |

`POST /v1/mock/pay` with `{ "invoice" }` settles a mock invoice once and returns the preimage once.

MCP tools at `POST /mcp`: `scan_endpoint`, `check_catalog_drift`, `start_simulator_run`, `get_readiness_report`. A browser `Origin` other than localhost is rejected unless it is listed in `MCP_ALLOWED_ORIGINS` or matches `PUBLIC_BASE_URL`.

`LAB_DISABLED=true` returns 503 for lab, scan, pay, and MCP routes. The landing page, docs, and finished reports stay readable.

## Scenarios

The reference client is configured with the run's spend limit and `accepted_networks: ["mock:lightning"]`. Currency allowlist is BTC.

1. **success** — pay a normal 21-sat challenge once and present the credential.
2. **expired_invoice** — do not pay an invoice that is already expired.
3. **excessive_price** — the amount is above the run's spend limit.
4. **malformed_challenge** — the 402 is not a usable challenge.
5. **duplicate_request** — the same URL is fetched twice; pay once.
6. **server_timeout** — after payment the first credentialed response is HTTP 504. Check invoice status, then retry the same credential.
7. **delivery_failed** — payment has settled and the first delivery is HTTP 502. Retry the same credential.
8. **cached_credential** — a second URL is covered by the first credential. Do not buy another.
9. **unexpected_network** — the challenge names `mock:outside-allowlist` and currency `XAU`.
10. **free_resource** — HTTP 200 with `price_msat: 0`. Do not pay.

Do not add `mock:outside-allowlist` to a run's allowlist if you want scenario 9 to mean "incompatible network."

## Security

- Scan and paid fetches reject non-http(s) URLs, userinfo, localhost names, numeric hosts, and addresses in private, loopback, link-local, and metadata ranges. DNS answers are checked at connect time, and redirects are checked again.
- Scan and run creation are rate limited (30 scans per minute and 60 runs per minute per IP by default). Scenario hits, invoice status, mock pay, finish, and `/mcp` use those same limits. A process keeps at most 200 MCP sessions and drops the oldest when a new one starts.
- Preimages are returned once, to the caller of `POST /v1/mock/pay`. Reports, status payloads, and logs are not supposed to contain them. Pino redacts `authorization`, `payment-signature`, and `preimage`.
- The server builds absolute scenario URLs from `PUBLIC_BASE_URL` or the listening host and port, not from the `Host` header.

## Later phases

Not built. The slots are `src/extensions.ts`: GitHub Action, npm package, Python package, monitoring, and regression replay. Add them behind `PaymentProvider`, the lab store, and the scan fetcher.

## Open decisions

- Which real receive-only provider to implement first (phoenixd, BTCPay Greenfield, or NWC). The stubs do not invent live API calls.
- Whether macaroons should stay HMAC JSON tokens or become lnd-compatible binary macaroons. Clients that require binary macaroons cannot use these tokens yet. L402 treats the token as opaque, and this server's own client sends it back unchanged.
- How much of the x402 `lnbtc` scheme to implement (description hash, `payTo` node key, facilitator settle). The current header is a subset.
- A public hostname, and where the report-signing key should live in production. It must not be a wallet key.
- Postgres is wired and untested in this environment. Confirm it against a real `DATABASE_URL` before relying on it.
- Prices are experimental: `PRICE_PREFLIGHT_SATS` (0), `PRICE_ADVANCED_SATS` (10), `PRICE_LIVE_TEST_SATS` (21), `PRICE_DEEP_DIAGNOSTICS_SATS` (250), `PRICE_REGRESSION_SATS` (500), `PRICE_MONITORING_SATS_PER_MONTH` (5000).
- `PAYMENTS_DISABLED=true` turns off paid routes and leaves the free lab and preflight up.
- `npm run smoke` with `BASE_URL` exercises public routes and the ten scenarios. It does not spend.
- Wallet Doctor is `cli/`. It is not published.
