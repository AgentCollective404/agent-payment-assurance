import { headerValue, isInternalFreeUsage } from "./free-usage.js";
import { sha256Hex } from "./ids.js";

export type FunnelBucket = "commercial" | "internal" | "test";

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
};

export type FunnelDayRow = {
  day: string;
  bucket: FunnelBucket;
  metric: string;
  count: number;
  amount: number;
};

export type PayerDayRow = { day: string; payerId: string; bucket: FunnelBucket };

const DISCOVERY_PATHS = new Set([
  "/llms.txt",
  "/skill.md",
  "/openapi.json",
  "/robots.txt",
  "/mcp/server-card",
]);

const EXEC_PREFIX = "exec:";

export function requestBucket(
  headers: Record<string, string | string[] | undefined>,
  allowlist: readonly string[],
): FunnelBucket {
  if (isInternalFreeUsage(headers, allowlist)) return "internal";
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
  };
}

export function discoveryHit(method: string, url: string, body: unknown): boolean {
  const path = url.split("?")[0] ?? url;
  if (method === "GET" && (DISCOVERY_PATHS.has(path) || path.startsWith("/.well-known/"))) return true;
  if (path !== "/mcp" || !body || typeof body !== "object") return false;
  const rpcMethod = (body as { method?: unknown }).method;
  return rpcMethod === "initialize" || rpcMethod === "tools/list";
}

export function freeExecution(method: string, url: string, body: unknown): { kind: "vet" | "drift" | "simulator" | "mcp"; tool?: string } | null {
  const path = url.split("?")[0] ?? url;
  if (method === "POST" && path === "/v1/vet") return { kind: "vet" };
  if (method === "POST" && path === "/v1/drift") return { kind: "drift" };
  if (path.startsWith("/v1/lab/")) return { kind: "simulator" };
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

export class FunnelCounter {
  readonly since: string;
  private readonly buckets: Record<FunnelBucket, FunnelCounts> = {
    commercial: emptyCounts(),
    internal: emptyCounts(),
    test: emptyCounts(),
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
    for (const bucket of ["commercial", "internal", "test"] as const) {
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
      daily: [...daily.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([day, counts]) => ({ day, ...counts })),
      note: "Commercial counts exclude internal and test traffic. Client identifiers are hashes of user-agent and a caller token. No IP addresses are stored.",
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
  }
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
