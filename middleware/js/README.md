# agent-assurance

Use this when a JavaScript agent is about to act on a tool or API result and you want a local trust verdict first.

The default path makes **no network calls**. It checks HTTP status, JSON, required fields, unexpected empty values, and an optional JSON Schema, then returns `{trusted, checks, problems}`.

Optional recovery is off until you pass `{ enabled: true, perCallLimitUsd, dailyCapUsd }`. Paid routes stay unused unless `allowPaid: true` as well. Spend limits are enforced in this client.

```js
import { verifyResult } from "agent-assurance";

const verdict = verifyResult(
  { status: 200, body: { price: "12.00", currency: "USD" } },
  {
    requiredFields: ["price", "currency"],
    schema: { type: "object", required: ["price"], properties: { price: { type: "string" } } },
  },
);
```

This package is prepared for npm and is not published.
