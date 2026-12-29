---
name: agent-assurance
description: Check whether a tool or API result can be trusted before acting on it.
---

# Agent Assurance

Use this when a tool or HTTP API returns a result and the agent is about to act on it.

1. Run the local checks first. Do not call Agent Assurance for the free path.
2. Require a 2xx HTTP status when a status is present.
3. Require valid JSON when the body looks like JSON.
4. Require the fields the next step needs.
5. Treat empty required values as untrusted.
6. If a JSON Schema is known, validate against it.
7. Act only when the verdict is `{"trusted": true, ...}`.

Optional recovery stays off unless the operator enables it and sets a per-call limit and a daily cap. Never pay without that explicit config.

Free recovery endpoints on the live mock server:

- verify: `POST https://agent-payment-assurance.apps.grok.bot/v1/vet`
- broken URL: `POST https://agent-payment-assurance.apps.grok.bot/v1/scan`
- source verification: `POST https://agent-payment-assurance.apps.grok.bot/v1/compatibility`
- cross-source compare: `POST https://agent-payment-assurance.apps.grok.bot/v1/drift`

OpenClaw documents skills as a directory with `SKILL.md`, and native plugins as `openclaw.plugin.json`. This example is a skill. A native tool plugin is not included because it would need the OpenClaw plugin SDK at runtime.
