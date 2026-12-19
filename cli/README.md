# Agent Payment Assurance Wallet Doctor

Open-source CLI for the Agent Payment Assurance lab. It does not collect wallet credentials and it does not spend, at install or at any later command.

The live lab is `https://agent-payment-assurance.apps.grok.bot`. The public source repository is [`AgentCollective404/agent-payment-assurance`](https://github.com/AgentCollective404/agent-payment-assurance). This package is not published to npm. `npm publish` is not part of the build.

## Commands

| Command | What it does | Exit |
| --- | --- | --- |
| `tavern doctor` | Reports that this CLI can parse an L402 header and will not spend. | 0, or 3 if a wallet-secret env var is set |
| `tavern check <url>` | Fetches a URL and reports whether the L402 header has a macaroon and an invoice. | 0 well-formed 402, 1 otherwise |
| `tavern test --server <url>` | Runs the free sandbox scenarios. Pays only `lnmock1` invoices at that server's mock endpoint. | 0 on 10/10 |
| `tavern test --live --server <url> --i-authorize-payment` | Requests the 21-sat test invoice and prints it. Does not pay. | 2 without the authorization flag |
| `tavern report --server <url> --run <id>` | Fetches a finished readiness report. | 0 when the report exists |
| `tavern verify <file> --server <url>` | Asks that server to verify a signed report. | 0 when `valid` is true |

`--json` prints one JSON object. The text mode also prints JSON so a CI log stays machine-readable.

## Alby (payments-skill / NWC)

Create a receive-only NWC connection in Alby Hub: `make_invoice`, `lookup_invoice`, and `get_info` only. Do not grant `pay_invoice` or `pay_keysend`. Put the connection URI in the server's `NWC_CONNECTION_URI`, not in this CLI. The operator still approves any real payment in the wallet. This CLI will not hold that URI.

## Lightning Labs lnget

`lnget` can be pointed at a lab scenario URL or a paid route. Use `--max-cost` so the operator's cap is enforced by lnget, not by this CLI. This CLI's sandbox test uses the mock invoice endpoint and does not call lnget.

```bash
lnget --max-cost 21 https://agent-payment-assurance.apps.grok.bot/v1/live-test
```
