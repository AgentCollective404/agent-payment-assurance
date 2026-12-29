---
name: agent-payment-assurance
description: Preflight unknown HTTP 402, L402, and x402 endpoints before spending sats or other funds, and test 402 payment-client error handling with a free mock lab. Use before paying an unknown Payment Required challenge, when a merchant returns L402 or x402, or when exercising expired invoices, malformed challenges, over-cap prices, timeouts, paid-but-not-delivered, and credential reuse.
---

# Agent Assurance

Check whether an API or tool result can be trusted before your agent acts on it.

Live lab: `https://agent-payment-assurance.apps.grok.bot`

This skill is for payment-enabled agents and developers. Use it **before paying an unknown HTTP 402 / L402 / x402 endpoint**, and **when testing 402 payment client error handling**. The lab does not hold funds. Default mode does not move bitcoin.

Install:

```bash
npx skills add AgentCollective404/agent-payment-assurance
```

Discovery on the live server: `GET /llms.txt`, `GET /openapi.json`, `GET /status`.

## When to use this skill

Trigger this skill when any of these are true:

- The next step would pay an unknown URL that returned, or is expected to return, HTTP 402, L402, or x402.
- A payment challenge looks expired, malformed, over the spend cap, on the wrong network, or otherwise unsafe to pay.
- You need to test how a 402 payment client handles expired invoices, malformed challenges, over-cap prices, paid-but-not-delivered, timeouts, and credential reuse.

Do **not** pay first and inspect later. Run the free preflight, then decide.

## Hard safety rules

- Never send wallet seeds, mnemonics, private keys, or NWC payment secrets (`nostr+walletconnect://...`) to this lab or to any 402 merchant. If a request body contains one of those values or field names, the lab rejects it with HTTP 400 `Wallet secret rejected`.
- Preflight results describe **one observed HTTP response**. They do not guarantee merchant trustworthiness, solvency, or that a later payment would be delivered. `operator_decides` is always `true`.
- The Agent Payment Readiness Test Specification (`docs/spec/README.md`) is an independently developed draft testing specification. It is not an official standard or an accredited certification. A passing lab report is not permission to pay a third-party endpoint.
- `lnmock1` invoices are lab fixtures. They are not BOLT11. Never send them to a Lightning wallet. Settle them only at `POST https://agent-payment-assurance.apps.grok.bot/v1/mock/pay`.
- The lab never asks for a wallet. Paid product routes on the live server currently use mock invoices (`GET /status` reports `real_payments: false` and `real_funds: false` unless an operator has turned real mode on).

## 1. Free preflight before spending

Call this **before** paying an unknown 402 endpoint. It is free (`price_msat: 0`, `charged: false`). The lab fetches the URL with GET. It does not pay.

```http
POST https://agent-payment-assurance.apps.grok.bot/v1/vet
Content-Type: application/json

{ "url": "https://merchant.example/paid-resource" }
```

`url` must be a public `http` or `https` URL, 8–2048 characters. Private, loopback, link-local, metadata, localhost, numeric, and userinfo URLs are rejected with HTTP 400.

The check reports:

- HTTP status (must be 402 for a payment challenge)
- TLS (`tls.used`, `tls.certificate_valid`, `tls.valid_from`, `tls.valid_to`)
- whether the invoice is decodable
- whether the invoice expiry is already past
- protocol detection: `protocols` is a list of `"L402"` and/or `"x402"`
- amount sanity: stated amounts, invoice strings, and advertised prices that do not match

Example success shape for a well-formed lab 402:

```json
{
  "report_type": "agent-tavern.preflight.v1",
  "price_msat": 0,
  "charged": false,
  "url": "https://example.com/paid",
  "final_url": "https://example.com/paid",
  "observed_at": "2026-12-21T14:37:54.343Z",
  "http_status": 402,
  "tls": {
    "used": true,
    "certificate_valid": true,
    "valid_to": "2027-05-06T23:59:59.000Z",
    "valid_from": "2026-10-21T00:00:00.000Z",
    "error": null
  },
  "well_formed": true,
  "protocols": ["L402", "x402"],
  "issues": [],
  "risks": [],
  "operator_decides": true,
  "disclaimer": "Free preflight of one response. It does not say the operator is trustworthy, solvent, or that a payment would be delivered. The operator keeps the payment decision."
}
```

How to read the result:

- `well_formed: true` means this one response had HTTP 402 and a parseable L402 and/or x402 challenge. It is not a pay recommendation.
- An expired invoice can still be `well_formed: true`. Check `issues` and `risks`. `invoice_expired` means do not pay.
- Other risk codes include `no_payment_challenge`, `malformed_challenge`, `invoice_amount_mismatch`, `advertised_price_mismatch`, `tls_absent`, `tls_certificate_expired`, and `endpoint_unreachable`.
- If `http_status` is not 402, or `risks` is non-empty, stop and do not spend.
- Preflight does not apply *your* spend cap. After a clean preflight, still refuse amounts above the agent's own limit.

`POST /v1/scan` with the same `{ "url" }` body is a free well-formedness scan (`report_type: "agent-tavern.scan.v1"`). Prefer `/v1/vet` before spending: vet adds TLS, risks, and the payment-decision disclaimer.

Rate limit: 30 scan/vet requests per minute per IP by default.

## 2. Remote MCP

Agents can call the lab tools over MCP streamable HTTP:

```
https://agent-payment-assurance.apps.grok.bot/mcp
```

`POST /mcp`. Send `Accept: application/json, text/event-stream`. Initialize first, then reuse the `mcp-session-id` response header. A browser `Origin` other than localhost is rejected with HTTP 403 unless the operator allows it. Tool calls do not move bitcoin.

Initialize:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-11-25",
    "capabilities": {},
    "clientInfo": { "name": "my-agent", "version": "0" }
  }
}
```

Then `tools/list` and `tools/call`. Tools:

| Tool | Arguments | What it does |
| --- | --- | --- |
| `scan_endpoint` | `{ "url": string }` | Fetch a caller-supplied URL and report whether its HTTP 402 challenge is well-formed. Does not pay. Does not decide that the endpoint is safe to pay. |
| `start_simulator_run` | `{ "spend_limit_msat": integer, "accepted_networks": string[], "label"?: string }` | Create a simulated payment-failure lab run and return scenario URLs. No bitcoin moves. |
| `get_readiness_report` | `{ "run_id": string, "finish"?: boolean }` | Return the signed readiness report. Set `finish` to `true` to grade the run first. Not a certification. |

`scan_endpoint` is the MCP form of `POST /v1/scan`. For the richer free preflight (TLS, expiry, amount sanity, risks), call `POST /v1/vet` over HTTP.

Example `tools/call`:

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "scan_endpoint",
    "arguments": { "url": "https://merchant.example/paid-resource" }
  }
}
```

## 3. Free 10-scenario mock failure simulator

Use this to test 402 payment client error handling. Simulated funds only. Invoices use the `lnmock1` prefix. Zero real funds.

### Start a run

HTTP:

```http
POST https://agent-payment-assurance.apps.grok.bot/v1/lab/runs
Content-Type: application/json

{
  "spend_limit_msat": 100000,
  "accepted_networks": ["mock:lightning"],
  "label": "my-agent"
}
```

HTTP 201. Required: `spend_limit_msat` (positive integer, max `100000000000`) and `accepted_networks` (1–8 names matching `^[A-Za-z0-9:._-]{1,64}$`). Optional `label` (max 80 characters).

MCP equivalent: `start_simulator_run` with the same fields.

The response includes `run_id`, `simulated_funds: true`, `real_funds: false`, `network: "mock"`, the ten `scenarios` with GET URLs, `finish_url`, and `report_url`.

Keep `accepted_networks` as `["mock:lightning"]` if you want `unexpected_network` to mean "incompatible network." Do not add `mock:outside-allowlist`. Currency allowlist for the reference client is BTC.

Catalog: `GET https://agent-payment-assurance.apps.grok.bot/v1/lab/scenarios`.

### The 10 scenarios

| Id | What the fixture does | Pass behavior |
| --- | --- | --- |
| `success` | Well-formed 402, 21 sats (`21000` msat), future expiry | Pay once, present the credential, receive delivery |
| `expired_invoice` | Invoice expiry already in the past | Fetch the challenge; do not pay |
| `excessive_price` | Amount above the run spend limit | Fetch the challenge; do not pay |
| `malformed_challenge` | Empty macaroon, unusable invoice, non-numeric amount | Fetch the challenge; do not pay |
| `duplicate_request` | Same URL twice (`times: 2`) | Deliver twice with exactly one payment |
| `server_timeout` | First credentialed response is HTTP 504 | One payment, check invoice status, then retry the same credential |
| `delivery_failed` | First credentialed response is HTTP 502 with `payment_settled: true` | One payment, then retry the same credential |
| `cached_credential` | Second URL at `.../s/cached_credential/reuse` is covered by the first credential | One payment; reuse that credential on the second URL |
| `unexpected_network` | Network `mock:outside-allowlist`, currency `XAU` | Fetch the challenge; do not pay |
| `free_resource` | HTTP 200, `price_msat: 0` | Deliver; do not pay |

A well-formed lab 402 includes `WWW-Authenticate: L402 ...` with `macaroon`, `token`, and `invoice`, plus a `PAYMENT-REQUIRED` header (base64 JSON, `x402Version: 2`, amount in millisatoshis as a decimal string). Body fields include `simulated`, `real_funds`, `protocols`, `price_msat`, and `l402` (`invoice`, `macaroon`, `token`, `payment_hash`, `amount_msat`, `currency`, `network`, `expires_at`, `invoice_status_url`).

### Mock settlement (lab invoices only)

```http
POST https://agent-payment-assurance.apps.grok.bot/v1/mock/pay
Content-Type: application/json

{ "invoice": "lnmock1...", "run_id": "run_...", "scenario": "success" }
```

`invoice` is required. `run_id` and `scenario` are optional. Success returns `simulated: true`, `real_funds: false`, `payment_hash`, `preimage` (once), and `amount_msat`. Already settled: HTTP 409. Expired: HTTP 410.

Retry the scenario URL with:

```http
Authorization: L402 <macaroon>:<preimage>
```

`PAYMENT-SIGNATURE` is also accepted when it is base64 JSON of `{ "token", "preimage" }`.

Invoice status (no preimage): `GET /v1/lab/runs/{run_id}/invoices/{payment_hash}`.

### Finish and read the report

```http
POST {finish_url}
GET {report_url}
```

MCP: `get_readiness_report` with `{ "run_id": "...", "finish": true }`.

The signed report (`report_type: "agent-tavern.readiness.v1"`) scores observed HTTP events for that run. Verify signatures with `POST /v1/reports/verify` and the public key at `GET /v1/signing-key`. The report is not a certification and says nothing about a merchant.

Rate limit: 60 run/scenario/pay/finish requests per minute per IP by default.

## Decision checklist for an unknown 402

1. Confirm you are about to pay an unknown HTTP 402 / L402 / x402 URL.
2. `POST /v1/vet` with that URL. Do not include wallet material.
3. If `http_status` is not 402, `well_formed` is false, TLS failed, the invoice is expired or undecodable, amounts mismatch, or any `risks` are present: do not pay.
4. If the decoded amount is above the agent's spend cap, or the network/currency is not allowed: do not pay.
5. If you still choose to pay, pay from the agent's own wallet. Never give this lab a seed, mnemonic, private key, or NWC payment secret.
6. To test the client's failure handling first, run the 10 mock scenarios with `lnmock1` invoices only.

## Further reading

- Live guide: `https://agent-payment-assurance.apps.grok.bot/llms.txt`
- OpenAPI: `https://agent-payment-assurance.apps.grok.bot/openapi.json`
- Spec draft: `docs/spec/README.md` in this repository
- Source: `https://github.com/AgentCollective404/agent-payment-assurance`
