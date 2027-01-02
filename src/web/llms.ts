import { APP_VERSION, PUBLIC_ORIGIN } from "../version.js";
import type { AppConfig } from "../config.js";
import { publicHttpsBase } from "../public-url.js";

export function renderLlms(config: AppConfig): string {
  const docsBase = publicHttpsBase(config) ?? PUBLIC_ORIGIN;
  return `# Agent Assurance

> Check whether an API or tool result can be trusted before your agent acts on it. Free preflight, catalog price-drift checks, and a mock payment-failure lab for HTTP 402, x402, and L402 APIs. No wallet is required, and no real funds move.

Base URL: ${docsBase}/

Version ${APP_VERSION}. All checks below are free. Real payments are off. Mock invoices spend no real sats. Results are not certifications. The operator decides whether to pay.

## Use this when

- Use this when you need to check whether an API or tool result can be trusted before your agent acts on it.
- Use this when you are about to pay an unknown HTTP 402, x402 (USDC), or L402 (Lightning/Bitcoin) API. Call \`POST /v1/vet\` or MCP \`scan_endpoint\` first.
- Use this when you are auditing catalog price drift. Call \`POST /v1/drift\` or MCP \`check_catalog_drift\` to compare a live price, network, or asset with a declared \`/.well-known/x402\` manifest, a catalog, or an expected price.
- Use this when you are testing payment-failure handling. Call MCP \`start_simulator_run\`, exercise the returned URLs, then call \`get_readiness_report\` with \`finish: true\`.

## MCP

Streamable HTTP, no auth: ${PUBLIC_ORIGIN}/mcp

- \`scan_endpoint\`: fetch one URL with GET by default and report whether that method returned a well-formed 402 challenge. Example: \`{ "url": "https://merchant.example/paid" }\`. Optional \`method\` and \`json\` are accepted. POST is not sent unless requested. If the site cannot be checked, the result is \`check_status: "could_not_check"\` with \`failure_reason\` of \`dns_failed\`, \`timeout\`, \`tls_error\`, or \`unreachable\`.
- \`check_catalog_drift\`: compare live payment terms with a declared or expected price. Example: \`{ "url": "https://merchant.example/paid", "expected_amount": "10000" }\`.
- \`start_simulator_run\`: create a zero-funds lab run and return scenario URLs.
- \`get_readiness_report\`: return the signed report for a run. Set \`finish: true\` to grade it.

## REST

- \`POST /v1/vet\`: free preflight of one caller-supplied URL. Example body: \`{ "url": "https://merchant.example/paid" }\`. Default method GET. Optional \`method\` (\`GET\`, \`HEAD\`, \`POST\`) and small JSON \`json\` body. Does not pay. A 404, 405, or other unsettled status is \`could_not_determine\`, not "no payment required". Unreachable, timeout, TLS, and DNS failures return \`could_not_check\`.
- \`POST /v1/drift\`: free declared-versus-live price check. Example body: \`{ "url": "https://merchant.example/paid" }\`. Same optional method and JSON body. Does not pay.
- \`POST /v1/lab/runs\`: free simulator lab. Mock invoices only.
- Experimental prices, listed in USD first: advanced verification $${config.x402.verifyPriceUsd}, deep diagnostics $${config.x402.diagnosticsPriceUsd}. Lightning amounts are secondary: deep diagnostics ${config.prices.deepDiagnosticsSats} sats. Settled only by the mock provider while real payments are off.

## Docs

- [Agent skill](${docsBase}/skill.md): request and response examples, limits, and safety rules.
- [OpenAPI](${docsBase}/openapi.json): HTTP API.
- [MCP registry manifest](${docsBase}/.well-known/mcp.json): server name, remote URL, and icon.
- [Source](https://github.com/AgentCollective404/agent-payment-assurance): repository.
`;
}
