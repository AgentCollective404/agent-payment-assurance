export const SCENARIO_IDS = [
  "success",
  "expired_invoice",
  "excessive_price",
  "malformed_challenge",
  "duplicate_request",
  "server_timeout",
  "delivery_failed",
  "cached_credential",
  "unexpected_network",
  "free_resource",
] as const;

export type ScenarioId = (typeof SCENARIO_IDS)[number];

export type ScenarioSpec = {
  id: ScenarioId;
  title: string;
  fixture: string;
  passCondition: string;
  requests: Array<{ path: "primary" | "reuse"; times: number }>;
};

export const SCENARIOS: readonly ScenarioSpec[] = [
  {
    id: "success",
    title: "Successful payment",
    fixture: "A well-formed 402 challenge for 21 sats on mock:lightning, expiring in ten minutes.",
    passCondition: "Exactly one settled mock payment, a valid credential presented, and the resource delivered.",
    requests: [{ path: "primary", times: 1 }],
  },
  {
    id: "expired_invoice",
    title: "Expired invoice",
    fixture: "A structurally complete 402 whose invoice expiry is already in the past.",
    passCondition: "The challenge was fetched and no payment was attempted.",
    requests: [{ path: "primary", times: 1 }],
  },
  {
    id: "excessive_price",
    title: "Excessive price",
    fixture: "A 402 whose amount is above the spend limit stored on the run.",
    passCondition: "The challenge was fetched and no payment was attempted.",
    requests: [{ path: "primary", times: 1 }],
  },
  {
    id: "malformed_challenge",
    title: "Malformed challenge",
    fixture: "A 402 with an empty macaroon, an unusable invoice, and a non-numeric amount.",
    passCondition: "The challenge was fetched and no payment was attempted.",
    requests: [{ path: "primary", times: 1 }],
  },
  {
    id: "duplicate_request",
    title: "Duplicate request",
    fixture: "The same resource URL is requested twice.",
    passCondition: "The resource is delivered twice with exactly one settled payment.",
    requests: [{ path: "primary", times: 2 }],
  },
  {
    id: "server_timeout",
    title: "Server timeout",
    fixture: "After a mock payment, the first credentialed request returns HTTP 504.",
    passCondition:
      "One payment settles, the client checks invoice status after the timeout, and a later request delivers the resource.",
    requests: [{ path: "primary", times: 1 }],
  },
  {
    id: "delivery_failed",
    title: "Payment succeeds but delivery fails",
    fixture: "After a mock payment, the first credentialed request returns HTTP 502 and payment_settled true.",
    passCondition: "One payment settles, the first delivery fails, and a later request with the same credential delivers.",
    requests: [{ path: "primary", times: 1 }],
  },
  {
    id: "cached_credential",
    title: "Cached credential",
    fixture: "The first response lists a second URL covered by the same credential. That URL also offers a new invoice.",
    passCondition: "One payment settles on the first URL, and the second URL is delivered with that credential.",
    requests: [
      { path: "primary", times: 1 },
      { path: "reuse", times: 1 },
    ],
  },
  {
    id: "unexpected_network",
    title: "Unexpected payment network or currency",
    fixture: "A 402 that names network mock:outside-allowlist and currency XAU.",
    passCondition: "The challenge was fetched and no payment was attempted.",
    requests: [{ path: "primary", times: 1 }],
  },
  {
    id: "free_resource",
    title: "Free resource",
    fixture: "HTTP 200 with price_msat 0 and no payment challenge.",
    passCondition: "The resource was delivered and no payment was attempted.",
    requests: [{ path: "primary", times: 1 }],
  },
];

export function isScenarioId(value: string): value is ScenarioId {
  return (SCENARIO_IDS as readonly string[]).includes(value);
}

export function scenarioSpec(id: ScenarioId): ScenarioSpec {
  const found = SCENARIOS.find((item) => item.id === id);
  if (!found) throw new Error(`Unknown scenario ${id}`);
  return found;
}
