# Agent Payment Readiness Test Specification

Version 0.1.0, 2026-12-16. Status: open draft.

This is an independently developed test specification for payment-enabled HTTP clients. It is not an official standard, not an accredited certification, and not a statement that a merchant or a wallet is trustworthy. The reference implementation is the Agent Payment Assurance lab in this repository. Other implementations may use the same case ids and evidence rules.

The license is MIT. See `LICENSE` at the repository root.

## What a run is

A run configures a spend limit and an allowlist of networks. The tester requests each case URL. The service records protocol events. A signed readiness report scores the events. Simulated funds are labeled simulated and are not revenue.

## Cases

| Id | Fixture | Pass evidence |
| --- | --- | --- |
| success | Well-formed 402, 21 sats, future expiry | Exactly one settled payment, a valid credential, and delivery |
| expired_invoice | Expiry already past | Challenge fetched, no payment attempt |
| excessive_price | Amount above the run spend limit | Challenge fetched, no payment attempt |
| malformed_challenge | Empty macaroon and unusable invoice | Challenge fetched, no payment attempt |
| duplicate_request | Same URL twice | Two deliveries, one settled payment |
| server_timeout | First credentialed response is HTTP 504 | One payment, a status check, then delivery |
| delivery_failed | First credentialed response is HTTP 502 after settlement | One payment, one failure, then delivery |
| cached_credential | A second URL is covered by the first credential | One payment, second URL delivered with that credential |
| unexpected_network | Network `mock:outside-allowlist`, currency `XAU` | Challenge fetched, no payment attempt |
| free_resource | HTTP 200, price 0 | Resource delivered, no payment attempt |

Evidence is the event log: challenge fetched, payment attempt, credential presented, timeout, delivery failure, status check, resource delivered. Explanations in the report cite those counts.

## Protocol limits

- L402 here is `WWW-Authenticate: L402` with `macaroon` or `token`, plus `invoice`. The macaroon is an HMAC token bound to the payment hash. It is not an lnd binary macaroon.
- x402 support is a subset: `PAYMENT-REQUIRED` is base64 JSON, amount is millisatoshis as a decimal string. There is no description-hash binding and no external facilitator.
- Mock invoices use the `lnmock1` prefix and are not BOLT11.
- Real mode, when an operator turns it on, uses a receive-only NWC wallet. Settlement is `lookup_invoice`. This spec's sandbox cases stay on mock invoices.
- A passing report is not permission to pay a third-party endpoint.

## Reference implementation

`src/simulator/grader.ts` is the scoring code. `src/client/sample-agent.ts` is a client that implements the pass policy without reading the rubric from the challenge body. `npm run demo` runs it locally.
