import { headerValue, isInternalFreeUsage } from "./free-usage.js";
import { sha256Hex } from "./ids.js";

export type FunnelBucket = "commercial" | "internal" | "test" | "internal_owner_test";

export type ToolSelectionCounts = {
  vet: number;
  drift: number;
  scan: number;
  simulator: number;
  verify: number;
  diagnostics: number;
  live_test: number;
  regression: number;
  mcp: Record<string, number>;
};

export type FunnelCounts = {
  ai_crawler_visits: number;
  tool_discovery: number;
  independent_discovery: number;
  pricing_requests: number;
  free_executions: {
    vet: number;
    drift: number;
    simulator: number;
    mcp: Record<string, number>;
  };
  tool_selection: ToolSelectionCounts;
  successful_executions: number;
  payment_challenges: number;
  successful_payments: {
    count: number;
    usdc_atomic: string;
    usdc: string;
    lightning_msat: number;
  };
  repeat_paying_clients: number;
  repeat_executions: number;
  net_profit_per_execution: number | null;
  stages: {
    discovery: number;
    tool_free: number;
    tool_paid: number;
    technical_success: number;
    task_completed: number;
    payment_challenge: number;
    payment_proof: number;
    settled_external: number;
  };
  by_audience: Record<string, number>;
  by_outcome: Record<string, number>;
  by_referral: Record<string, number>;
  discovery_pages: Record<string, number>;
  discovery_bots: Record<string, number>;
  endpoints: Record<string, number>;
};

export type FunnelDayRow = {
  day: string;
  bucket: FunnelBucket;
  metric: string;
  count: number;
  amount: number;
};

export type PayerDayRow = { day: string; payerId: string; bucket: FunnelBucket };

export const DEFINITIONS_APPLY_FROM = "2026-12-30";

const DISCOVERY_PATHS = new Set([
  "/llms.txt",
  "/skill.md",
  "/openapi.json",
  "/robots.txt",
  "/mcp/server-card",
  "/api/v1/discover",
  "/pricing.json",
  "/.well-known/mcp.json",
  "/.well-known/mcp/server-card.json",
  "/.well-known/jwks.json",
]);

const EXEC_PREFIX = "exec:";

export function requestBucket(
  headers: Record<string, string | string[] | undefined>,
  allowlist: readonly string[],
): FunnelBucket {
  if (isInternalFreeUsage(headers, allowlist)) return "internal";
  const owner = headerValue(headers["x-tavern-owner-test"]);
  if (owner && ["1", "true", "yes", "on"].includes(owner.toLowerCase())) return "internal_owner_test";
  const marker = headerValue(headers["x-tavern-test"]);
  if (marker && ["1", "true", "yes", "on"].includes(marker.toLowerCase())) return "test";
  return "commercial";
}

export function emptyToolSelection(): ToolSelectionCounts {
  return {
    vet: 0,
    drift: 0,
    scan: 0,
    simulator: 0,
    verify: 0,
    diagnostics: 0,
    live_test: 0,
    regression: 0,
    mcp: {},
  };
}

export function emptyCounts(): FunnelCounts {
  return {
    ai_crawler_visits: 0,
    tool_discovery: 0,
    independent_discovery: 0,
    pricing_requests: 0,
    free_executions: { vet: 0, drift: 0, simulator: 0, mcp: {} },
    tool_selection: emptyToolSelection(),
    successful_executions: 0,
    payment_challenges: 0,
    successful_payments: { count: 0, usdc_atomic: "0", usdc: "0", lightning_msat: 0 },
    repeat_paying_clients: 0,
    repeat_executions: 0,
    net_profit_per_execution: null,
    stages: {
      discovery: 0,
      tool_free: 0,
      tool_paid: 0,
      technical_success: 0,
      task_completed: 0,
      payment_challenge: 0,
      payment_proof: 0,
      settled_external: 0,
    },
    by_audience: {},
    by_outcome: {},
    by_referral: {},
    discovery_pages: {},
    discovery_bots: {},
    endpoints: {},
  };
}

export function discoveryHit(method: string, url: string, body: unknown): boolean {
  const path = url.split("?")[0] ?? url;
  if (method === "GET" && DISCOVERY_PATHS.has(path)) return true;
  if (path !== "/mcp" || !body || typeof body !== "object") return false;
  const rpcMethod = (body as { method?: unknown }).method;
  return rpcMethod === "initialize" || rpcMethod === "tools/list";
}

export function freeExecution(method: string, url: string, body: unknown): { kind: "vet" | "drift" | "simulator" | "mcp"; tool?: string } | null {
  const path = url.split("?")[0] ?? url;
  if (method === "POST" && path === "/v1/vet") return { kind: "vet" };
  if (method === "POST" && path === "/v1/drift") return { kind: "drift" };
  if (method === "POST" && path === "/v1/lab/runs") return { kind: "simulator" };
  if (path === "/mcp" && body && typeof body === "object" && (body as { method?: unknown }).method === "tools/call") {
    const params = (body as { params?: { name?: unknown } }).params;
    const tool = typeof params?.name === "string" ? params.name : "unknown";
    return { kind: "mcp", tool };
  }
  return null;
}

export function toolSelection(method: string, url: string, body: unknown): { kind: keyof Omit<ToolSelectionCounts, "mcp"> | "mcp"; tool?: string } | null {
  const path = url.split("?")[0] ?? url;
  if (method === "POST" && path === "/v1/vet") return { kind: "vet" };
  if (method === "POST" && path === "/v1/drift") return { kind: "drift" };
  if (method === "POST" && path === "/v1/scan") return { kind: "scan" };
  if (method === "POST" && path === "/v1/lab/runs") return { kind: "simulator" };
  if (method === "POST" && path === "/v1/verify") return { kind: "verify" };
  if (method === "POST" && path === "/v1/diagnostics") return { kind: "diagnostics" };
  if (method === "POST" && path === "/v1/live-test") return { kind: "live_test" };
  if (method === "POST" && path === "/v1/regression") return { kind: "regression" };
  if (path === "/mcp" && body && typeof body === "object" && (body as { method?: unknown }).method === "tools/call") {
    const params = (body as { params?: { name?: unknown } }).params;
    const tool = typeof params?.name === "string" ? params.name : "unknown";
    return { kind: "mcp", tool };
  }
  return null;
}

/** Hash of user-agent plus a caller token. Never includes an IP address. */
export function anonymousClientKey(headers: Record<string, string | string[] | undefined>): string | null {
  const userAgent = headerValue(headers["user-agent"]) ?? "";
  const token =
    headerValue(headers.authorization) ??
    headerValue(headers["x-tavern-client"]) ??
    headerValue(headers["payment-signature"]) ??
    "";
  if (!userAgent && !token) return null;
  return sha256Hex(`${userAgent}\n${token}`);
}

export function executionClientId(clientKey: string): string {
  return `${EXEC_PREFIX}${clientKey}`;
}

export type Audience = "external" | "directory_checker" | "monitoring" | "internal" | "test" | "internal_owner_test" | "unknown";

export function audienceOf(
  headers: Record<string, string | string[] | undefined>,
  allowlist: readonly string[],
  trafficClass: string,
): Audience {
  if (isInternalFreeUsage(headers, allowlist) || trafficClass === "internal") return "internal";
  const owner = headerValue(headers["x-tavern-owner-test"]);
  if (owner && ["1", "true", "yes", "on"].includes(owner.toLowerCase())) return "internal_owner_test";
  const marker = headerValue(headers["x-tavern-test"]);
  if (marker && ["1", "true", "yes", "on"].includes(marker.toLowerCase())) return "test";
  if (trafficClass === "directory_checker") return "directory_checker";
  const userAgent = (headerValue(headers["user-agent"]) ?? "").toLowerCase();
  if (!userAgent) return "unknown";
  if (/(monitor|prober|uptime|healthcheck|mcpbeat|sentinel)/.test(userAgent)) return "monitoring";
  return "external";
}

export function referralCategory(referer: string | null): "none" | "search" | "other" {
  if (!referer) return "none";
  const lower = referer.toLowerCase();
  if (/(google\.|bing\.|duckduckgo\.|search\.)/.test(lower)) return "search";
  return "other";
}

export function discoveryPage(method: string, url: string, body: unknown): string | null {
  if (!discoveryHit(method, url, body)) return null;
  const path = url.split("?")[0] ?? url;
  if (path === "/mcp") {
    const rpcMethod = body && typeof body === "object" ? (body as { method?: unknown }).method : null;
    return typeof rpcMethod === "string" ? `mcp:${rpcMethod}` : "mcp";
  }
  return path;
}

export function mcpToolFailed(payload: string | undefined): boolean {
  if (!payload) return false;
  return /"isError"\s*:\s*true/.test(payload);
}

export type TaskOutcome = "problem_identified" | "conclusion" | "invalid_input" | "tool_error" | "inconclusive" | "not_a_task";

export function taskOutcome(path: string, status: number, payload: string | undefined, mcpFailed: boolean): TaskOutcome {
  if (status === 400) return "invalid_input";
  if (mcpFailed || status >= 500) return "tool_error";
  if (status < 200 || status >= 300) return "not_a_task";
  const body = parsePayload(payload);
  if (!body) return path.startsWith("/v1/") || path === "/mcp" ? "conclusion" : "not_a_task";
  const issues = Array.isArray(body.issues) ? body.issues.map(issueCode) : [];
  if (
    body.check_status === "could_not_check" ||
    typeof body.failure_reason === "string" ||
    body.http_status === 0 ||
    issues.includes("endpoint_unreachable") ||
    issues.includes("could_not_check") ||
    (body.well_formed === undefined && path === "/v1/scan" && body.http_status == null)
  ) {
    return "inconclusive";
  }
  const problematic =
    body.well_formed === false ||
    body.drift_detected === true ||
    issues.length > 0 ||
    (Array.isArray(body.risks) && body.risks.length > 0);
  if (problematic) return "problem_identified";
  if (path === "/v1/vet" || path === "/v1/scan" || path === "/v1/drift" || path === "/mcp") return "conclusion";
  return "not_a_task";
}

export function scanFailureReason(payload: string | undefined): "dns_failed" | "timeout" | "tls_error" | "unreachable" | null {
  const body = parsePayload(payload);
  if (!body) return null;
  const reason = body.failure_reason;
  if (reason === "dns_failed" || reason === "timeout" || reason === "tls_error" || reason === "unreachable") return reason;
  if (body.check_status === "could_not_check" || body.http_status === 0) return "unreachable";
  return null;
}

export function couldNotCheckResult(payload: string | undefined): boolean {
  return scanFailureReason(payload) !== null;
}

function issueCode(issue: unknown): string {
  if (typeof issue === "string") return issue;
  if (issue && typeof issue === "object" && "code" in issue && typeof (issue as { code: unknown }).code === "string") {
    return (issue as { code: string }).code;
  }
  return String(issue);
}

function parsePayload(payload: string | undefined): Record<string, unknown> | null {
  if (!payload) return null;
  const text = payload.includes("data:") ? (payload.split("data:").at(-1) ?? payload) : payload;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (record.result && typeof record.result === "object") {
      const content = (record.result as { content?: Array<{ text?: string }> }).content;
      const inner = content?.[0]?.text;
      if (typeof inner === "string") {
        try {
          const report = JSON.parse(inner) as unknown;
          if (report && typeof report === "object") return report as Record<string, unknown>;
        } catch {
          return record;
        }
      }
    }
    return record;
  } catch {
    return null;
  }
}

export class FunnelCounter {
  readonly since: string;
  private readonly buckets: Record<FunnelBucket, FunnelCounts> = {
    commercial: emptyCounts(),
    internal: emptyCounts(),
    test: emptyCounts(),
    internal_owner_test: emptyCounts(),
  };
  private readonly payerDays = new Map<string, Set<string>>();
  private readonly executionDays = new Map<string, Set<string>>();

  constructor(since = new Date().toISOString()) {
    this.since = since;
  }

  add(bucket: FunnelBucket, metric: string, count = 1, amount = 0): void {
    applyMetric(this.buckets[bucket], metric, count, amount);
  }

  notePayer(bucket: FunnelBucket, payerId: string, day: string): void {
    const key = `${bucket}:${payerId}`;
    const days = this.payerDays.get(key) ?? new Set<string>();
    days.add(day);
    this.payerDays.set(key, days);
    this.buckets[bucket].repeat_paying_clients = this.repeatCount(bucket, this.payerDays, (id) => !id.startsWith(EXEC_PREFIX));
  }

  noteExecutionClient(bucket: FunnelBucket, clientKey: string, day: string): void {
    const key = `${bucket}:${executionClientId(clientKey)}`;
    const days = this.executionDays.get(key) ?? new Set<string>();
    days.add(day);
    this.executionDays.set(key, days);
    this.buckets[bucket].repeat_executions = this.repeatCount(bucket, this.executionDays, (id) => id.startsWith(EXEC_PREFIX));
  }

  snapshot(options: {
    persistedDaily: boolean;
    callCostUsd: number;
    facilitatorFeeBps: number;
    daily: FunnelDayRow[];
    payerDays: PayerDayRow[];
  }): Record<string, unknown> {
    const payerRows = options.payerDays.filter((row) => !row.payerId.startsWith(EXEC_PREFIX));
    const executionRows = options.payerDays.filter((row) => row.payerId.startsWith(EXEC_PREFIX));
    for (const bucket of ["commercial", "internal", "test", "internal_owner_test"] as const) {
      this.buckets[bucket].repeat_paying_clients = this.repeatCount(bucket, this.payerDays, (id) => !id.startsWith(EXEC_PREFIX), payerRows);
      this.buckets[bucket].repeat_executions = this.repeatCount(bucket, this.executionDays, (id) => id.startsWith(EXEC_PREFIX), executionRows);
      this.buckets[bucket].net_profit_per_execution = profit(this.buckets[bucket], options.callCostUsd, options.facilitatorFeeBps);
    }
    const daily = new Map<string, Record<FunnelBucket, FunnelCounts>>();
    for (const row of options.daily) {
      const current = daily.get(row.day) ?? {
        commercial: emptyCounts(),
        internal: emptyCounts(),
        test: emptyCounts(),
        internal_owner_test: emptyCounts(),
      };
      applyMetric(current[row.bucket], row.metric, row.count, row.amount);
      daily.set(row.day, current);
    }
    return {
      since: this.since,
      process_local: true,
      persisted_daily: options.persistedDaily,
      commercial: cloneCounts(this.buckets.commercial),
      internal: cloneCounts(this.buckets.internal),
      test: cloneCounts(this.buckets.test),
      internal_owner_test: cloneCounts(this.buckets.internal_owner_test),
      daily: [...daily.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([day, counts]) => ({ day, ...counts })),
      note: "Commercial counts exclude internal and test traffic. Client identifiers are hashes of user-agent and a caller token. No IP addresses are stored.",
      definitions_apply_from: DEFINITIONS_APPLY_FROM,
      definitions_note:
        "Counts recorded before definitions_apply_from keep the definitions in force when they were stored. New discovery, simulator, success, and task-completion rules apply from that date. Historical rows are not rewritten.",
      repeat_executions_confirmed: false,
      repeat_executions_note:
        "repeat_executions is unconfirmed. It keys a hash of user-agent plus an optional caller token, which cannot prove a real repeat customer.",
      referral_note:
        "Referral is a coarse category only: none, search, or other. Full referrer URLs are not stored.",
    };
  }

  private repeatCount(
    bucket: FunnelBucket,
    local: Map<string, Set<string>>,
    keep: (id: string) => boolean,
    persisted: PayerDayRow[] = [],
  ): number {
    const daysByClient = new Map<string, Set<string>>();
    for (const [key, days] of local) {
      if (!key.startsWith(`${bucket}:`)) continue;
      const id = key.slice(bucket.length + 1);
      if (!keep(id)) continue;
      daysByClient.set(key, new Set(days));
    }
    for (const row of persisted) {
      if (row.bucket !== bucket) continue;
      if (!keep(row.payerId)) continue;
      const key = `${bucket}:${row.payerId}`;
      const days = daysByClient.get(key) ?? new Set<string>();
      days.add(row.day);
      daysByClient.set(key, days);
    }
    return [...daysByClient.values()].filter((days) => days.size >= 2).length;
  }
}

function profit(counts: FunnelCounts, callCostUsd: number, facilitatorFeeBps: number): number | null {
  // Costs default to 0, which means unknown rather than free. Never estimate.
  if (callCostUsd <= 0 && facilitatorFeeBps <= 0) return null;
  const revenue = Number(counts.successful_payments.usdc);
  if (revenue <= 0 || counts.successful_payments.count <= 0) return null;
  const fee = revenue * (facilitatorFeeBps / 10_000);
  const executions = counts.successful_payments.count;
  return (revenue - fee - callCostUsd * executions) / executions;
}

function applyMetric(target: FunnelCounts, metric: string, count: number, amount: number): void {
  if (metric === "ai_crawler_visits") target.ai_crawler_visits += count;
  else if (metric === "tool_discovery") target.tool_discovery += count;
  else if (metric === "independent_discovery") target.independent_discovery += count;
  else if (metric === "pricing_requests") target.pricing_requests += count;
  else if (metric === "payment_challenges") target.payment_challenges += count;
  else if (metric === "successful_executions") target.successful_executions += count;
  else if (metric === "free_vet") target.free_executions.vet += count;
  else if (metric === "free_drift") target.free_executions.drift += count;
  else if (metric === "free_simulator") target.free_executions.simulator += count;
  else if (metric.startsWith("mcp:")) {
    const tool = metric.slice(4);
    target.free_executions.mcp[tool] = (target.free_executions.mcp[tool] ?? 0) + count;
  } else if (metric.startsWith("tool_sel:")) {
    applyToolSelection(target.tool_selection, metric.slice("tool_sel:".length), count);
  } else if (metric === "payment_usdc") {
    addUsdc(target, count, amount);
  } else if (metric === "payment_lightning") {
    target.successful_payments.count += count;
    target.successful_payments.lightning_msat += amount;
  } else if (metric === "stage:discovery") target.stages.discovery += count;
  else if (metric === "stage:tool_free") target.stages.tool_free += count;
  else if (metric === "stage:tool_paid") target.stages.tool_paid += count;
  else if (metric === "stage:technical_success") target.stages.technical_success += count;
  else if (metric === "stage:task_completed") target.stages.task_completed += count;
  else if (metric === "stage:payment_challenge") target.stages.payment_challenge += count;
  else if (metric === "stage:payment_proof") target.stages.payment_proof += count;
  else if (metric === "stage:settled_external") target.stages.settled_external += count;
  else if (metric.startsWith("audience:")) bump(target.by_audience, metric.slice(9), count);
  else if (metric.startsWith("outcome:")) bump(target.by_outcome, metric.slice(8), count);
  else if (metric.startsWith("referral:")) bump(target.by_referral, metric.slice(9), count);
  else if (metric.startsWith("disc_page:")) bump(target.discovery_pages, metric.slice(10), count);
  else if (metric.startsWith("disc_bot:")) bump(target.discovery_bots, metric.slice(9), count);
  else if (metric.startsWith("endpoint:")) bump(target.endpoints, metric.slice(9), count);
}

function bump(target: Record<string, number>, key: string, count: number): void {
  target[key] = (target[key] ?? 0) + count;
}

function applyToolSelection(target: ToolSelectionCounts, name: string, count: number): void {
  if (name === "vet" || name === "drift" || name === "scan" || name === "simulator" || name === "verify" || name === "diagnostics" || name === "live_test" || name === "regression") {
    target[name] += count;
    return;
  }
  if (name.startsWith("mcp:")) {
    const tool = name.slice(4);
    target.mcp[tool] = (target.mcp[tool] ?? 0) + count;
  }
}

function addUsdc(target: FunnelCounts, count: number, atomic: number): void {
  target.successful_payments.count += count;
  const next = BigInt(target.successful_payments.usdc_atomic) + BigInt(Math.round(atomic));
  target.successful_payments.usdc_atomic = next.toString();
  target.successful_payments.usdc = formatUsdc(next);
}

export function formatUsdc(atomic: bigint): string {
  const whole = atomic / 1_000_000n;
  const fraction = (atomic % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole.toString()}.${fraction}` : whole.toString();
}

function cloneCounts(counts: FunnelCounts): FunnelCounts {
  return {
    ...counts,
    free_executions: { ...counts.free_executions, mcp: { ...counts.free_executions.mcp } },
    tool_selection: { ...counts.tool_selection, mcp: { ...counts.tool_selection.mcp } },
    successful_payments: { ...counts.successful_payments },
    stages: { ...counts.stages },
    by_audience: { ...counts.by_audience },
    by_outcome: { ...counts.by_outcome },
    by_referral: { ...counts.by_referral },
    discovery_pages: { ...counts.discovery_pages },
    discovery_bots: { ...counts.discovery_bots },
    endpoints: { ...counts.endpoints },
  };
}

export function pricingDocument(): Record<string, unknown> {
  const free = (method: string, path: string, summary: string) => ({
    method,
    path,
    billing: "free",
    price_usd: 0,
    live: true,
    summary,
  });
  const paid = (method: string, path: string, priceUsd: number, summary: string) => ({
    method,
    path,
    billing: "paid",
    price_usd: priceUsd,
    live: false,
    summary,
  });
  return {
    currency: "USD",
    real_payments_enabled: false,
    note: "Free routes are live. Paid routes are not yet live. Real payments stay off.",
    routes: [
      free("POST", "/v1/vet", "Free preflight of one HTTP 402 URL."),
      free("POST", "/v1/drift", "Free declared-versus-live price check."),
      free("POST", "/v1/scan", "Free challenge scan."),
      free("POST", "/v1/lab/runs", "Free mock failure simulator."),
      free("POST", "/mcp", "Free MCP tools."),
      paid("POST", "/v1/verify", 0.005, "Advanced verification. Not yet live."),
      paid("POST", "/v1/diagnostics", 0.01, "Deep diagnostics. Not yet live."),
      paid("POST", "/v1/live-test", 0.021, "Live test. Not yet live."),
      paid("POST", "/v1/regression", 0.05, "Regression report. Not yet live."),
    ],
  };
}

export function discoverDocument(origin: string): Record<string, unknown> {
  return {
    name: "Agent Assurance",
    services: [
      { id: "trust", summary: "Use this when you need to check whether an API or tool result can be trusted before your agent acts on it." },
      { id: "preflight", summary: "Use this when you are about to pay an unknown HTTP 402, x402, or L402 API." },
      { id: "drift", summary: "Use this when auditing catalog price drift." },
      { id: "simulator", summary: "Use this when testing payment-failure handling with mock funds." },
    ],
    capabilities: ["scan_endpoint", "check_catalog_drift", "start_simulator_run", "get_readiness_report"],
    prices: pricingDocument(),
    links: {
      mcp: `${origin}/mcp`,
      openapi: `${origin}/openapi.json`,
      llms: `${origin}/llms.txt`,
      skill: `${origin}/skill.md`,
      pricing: `${origin}/pricing.json`,
      dashboard: `${origin}/dashboard`,
    },
  };
}

export function renderDashboard(funnel: Record<string, unknown>): string {
  const commercial = funnel.commercial as FunnelCounts;
  const internal = funnel.internal as FunnelCounts;
  const test = funnel.test as FunnelCounts;
  const row = (label: string, counts: FunnelCounts) =>
    `<tr><td>${label}</td><td>${counts.ai_crawler_visits}</td><td>${counts.tool_discovery}</td><td>${counts.pricing_requests}</td><td>${counts.free_executions.vet + counts.free_executions.drift + counts.free_executions.simulator}</td><td>${counts.payment_challenges}</td><td>${counts.successful_payments.count} (${counts.successful_payments.usdc} USDC, ${counts.successful_payments.usdc_atomic} atomic, ${counts.successful_payments.lightning_msat} msat)</td><td>${counts.repeat_paying_clients}</td><td>${counts.net_profit_per_execution ?? "null"}</td></tr>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Agent Assurance dashboard</title>
</head>
<body>
<h1>Agent funnel</h1>
<p>Aggregate counts only. No identities, IP addresses, or full user agents. Internal and test traffic are listed separately from commercial counts. Real payments are off.</p>
<p>Since ${String(funnel.since)}. Daily rollup persisted: ${funnel.persisted_daily ? "yes" : "no"}.</p>
<table>
<thead><tr><th>Bucket</th><th>Crawler visits</th><th>Discovery</th><th>Pricing</th><th>Free API</th><th>402s</th><th>Payments</th><th>Repeat payers</th><th>Net profit / execution</th></tr></thead>
<tbody>
${row("Commercial", commercial)}
${row("Internal", internal)}
${row("Test", test)}
</tbody>
</table>
</body>
</html>`;
}
