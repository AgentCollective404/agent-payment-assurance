import { APP_VERSION, PUBLIC_ORIGIN } from "../version.js";

export function renderSkill(): string {
  return `# Agent Assurance

Version ${APP_VERSION}. Check whether an API or tool result can be trusted before your agent acts on it. Free checks for AI agents that are about to call a paid HTTP API.

Live server: ${PUBLIC_ORIGIN}
MCP: ${PUBLIC_ORIGIN}/mcp (streamable HTTP, no auth)
Source: https://github.com/AgentCollective404/agent-payment-assurance

No wallet is required. These checks do not move bitcoin or USDC. A result is not a certification and does not say a merchant is trustworthy. The operator decides whether to pay.

## When to call

- Use \`POST /v1/vet\` or MCP \`scan_endpoint\` before paying an unknown HTTP 402, x402, or L402 API.
- Use \`POST /v1/drift\` or MCP \`check_catalog_drift\` when auditing whether a live price, network, or asset matches a declared \`/.well-known/x402\` manifest, a catalog, or an expected price.
- Use MCP \`start_simulator_run\` and then \`get_readiness_report\` with \`finish: true\` to test payment-failure handling with mock invoices.

## Limits

- URLs must be public \`http\` or \`https\`, 8 to 2048 characters. Private, loopback, link-local, metadata, localhost, and userinfo URLs are rejected.
- Scan and drift requests are rate limited.
- Request bodies that contain wallet seeds, mnemonics, or private keys are rejected.
- Simulator invoices use the \`lnmock1\` prefix. They are not BOLT11. Settle them only at \`POST /v1/mock/pay\`.

## POST /v1/vet

\`\`\`http
POST ${PUBLIC_ORIGIN}/v1/vet
Content-Type: application/json

{ "url": "https://merchant.example/paid" }
\`\`\`

Example response fields: \`report_type\` (\`agent-tavern.preflight.v1\`), \`price_msat\` (0), \`charged\` (false), \`http_status\`, \`tls\`, \`well_formed\`, \`protocols\`, \`issues\`, \`risks\`, \`operator_decides\` (true), \`method\`, \`payment_determination\`, \`payment_determination_reason\`, \`suggested_method\`.

Default method is GET. \`method\` may be \`GET\`, \`HEAD\`, or \`POST\`. A JSON \`json\` body is accepted only with POST and is capped at 4096 bytes. The check does not send POST unless asked. If GET returns 404 or 405, the result is \`could_not_determine\` and may suggest POST. "No payment requested" applies only to the method that was tested. If the site cannot be reached, the result is \`check_status: "could_not_check"\` with \`failure_reason\` set to \`dns_failed\`, \`timeout\`, \`tls_error\`, or \`unreachable\`.

## POST /v1/drift

\`\`\`http
POST ${PUBLIC_ORIGIN}/v1/drift
Content-Type: application/json

{
  "url": "https://merchant.example/paid",
  "expected_amount": "10000",
  "expected_network": "base",
  "expected_asset": "USDC"
}
\`\`\`

If \`catalog_url\` and every \`expected_*\` field are omitted, the server tries \`<origin>/.well-known/x402\`. A missing or non-JSON catalog does not fail the live check.

Example response fields: \`report_type\` (\`agent-tavern.drift.v1\`), \`price_msat\` (0), \`charged\` (false), \`declared_source\`, \`declared\`, \`live\`, \`drift_detected\`, \`mismatches\`, \`summary\`, \`operator_decides\` (true).

## MCP tools

Connect to \`${PUBLIC_ORIGIN}/mcp\` with streamable HTTP. No API key.

- \`scan_endpoint\` — \`{ "url": "https://merchant.example/paid", "method": "GET" }\`. Optional \`method\` and \`json\`. Returns protocols, http_status, well_formed, issues, method, and payment_determination.
- \`check_catalog_drift\` — \`{ "url": "https://merchant.example/paid", "expected_amount": "10000" }\`. Returns drift_detected, declared, live, and mismatches.
- \`start_simulator_run\` — \`{ "spend_limit_msat": 100000, "accepted_networks": ["mock:lightning"] }\`. Returns run_id and scenario URLs.
- \`get_readiness_report\` — \`{ "run_id": "run_...", "finish": true }\`. Returns the signed readiness report.

## Safety

Never send a wallet seed, mnemonic, private key, or NWC connection secret. Reports describe one observed response. They are not permission to pay.
`;
}
