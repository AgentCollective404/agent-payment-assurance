# Agent Assurance middleware

Use this when an agent is about to act on a tool or API result and you need a local trust check first.

These packages wrap any tool or API result and run **free local checks** with no network calls:

- valid HTTP status
- valid JSON
- required fields present
- unexpected empty results
- JSON Schema validation

They return a machine-readable verdict:

```json
{
  "trusted": false,
  "checks": ["http_status", "valid_json", "required_fields", "json_schema"],
  "problems": ["Missing required field: price"]
}
```

Optional paid recovery is **off by default**. It runs only when a developer enables it and sets a per-call limit and a daily cap. Limits are enforced in the client. Without that explicit config, the packages never pay and never call a paid route.

For now, recovery points at the existing Agent Assurance free and mock endpoints:

- verify: `POST /v1/vet`
- broken-URL recovery: `POST /v1/scan`
- source verification: `POST /v1/compatibility`
- cross-source compare: `POST /v1/drift`

Paid routes such as `POST /v1/verify` stay unused unless `allow_paid` is set together with spend limits. The live Agent Assurance app currently runs with real payments off.

## Packages

- Python: [`python/`](python/) (`agent-assurance`)
- JavaScript: [`js/`](js/) (`agent-assurance`)

These packages are ready to publish. They have **not** been published to PyPI or npm.

## Examples

See [`examples/`](examples/) for LangChain, CrewAI, OpenAI Agents SDK, Claude Agent SDK, n8n, OpenClaw, and plain Python/JS.
