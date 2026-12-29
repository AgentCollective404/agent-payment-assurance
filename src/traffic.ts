import { headerValue, isInternalFreeUsage } from "./free-usage.js";

export const TRAFFIC_CLASSES = [
  "search_crawler",
  "ai_crawler",
  "mcp_client",
  "agent_or_script",
  "browser",
  "directory_checker",
  "internal",
] as const;

export const PATH_GROUPS = ["homepage", "discovery", "mcp", "vet", "drift", "simulator", "other"] as const;

export type TrafficClass = (typeof TRAFFIC_CLASSES)[number];
export type PathGroup = (typeof PATH_GROUPS)[number];

export type TrafficDayRow = {
  day: string;
  trafficClass: TrafficClass;
  pathGroup: PathGroup;
  uaToken: string;
  count: number;
};

const AI_TOKENS = [
  "Google-Extended",
  "ChatGPT-User",
  "Claude-User",
  "anthropic-ai",
  "PerplexityBot",
  "Applebot-Extended",
  "meta-externalagent",
  "ImagesiftBot",
  "Omgilibot",
  "ClaudeBot",
  "Bytespider",
  "Amazonbot",
  "GPTBot",
  "CCBot",
  "Diffbot",
  "YouBot",
  "cohere-ai",
];

const SEARCH_TOKENS = [
  "DuckDuckBot",
  "Baiduspider",
  "Googlebot",
  "YandexBot",
  "Applebot",
  "Bingbot",
  "Slurp",
  "Sogou",
];

const DIRECTORY_TOKENS = [
  "registry.modelcontextprotocol",
  "Better Uptime",
  "UptimeRobot",
  "StatusCake",
  "Site24x7",
  "Pingdom",
  "Checkly",
  "mcptry",
  "Glama",
  "mcp-registry",
];

const SCRIPT_TOKENS = [
  "python-requests",
  "Go-http-client",
  "node-fetch",
  "undici",
  "axios",
  "httpx",
  "curl",
  "x402",
];

const KNOWN_TOKENS = [...DIRECTORY_TOKENS, ...AI_TOKENS, ...SEARCH_TOKENS, ...SCRIPT_TOKENS].sort(
  (left, right) => right.length - left.length,
);

export function pathGroup(url: string): PathGroup {
  const path = url.split("?")[0] ?? url;
  if (path === "/") return "homepage";
  if (
    path === "/llms.txt" ||
    path === "/skill.md" ||
    path === "/openapi.json" ||
    path === "/robots.txt" ||
    path.startsWith("/.well-known/")
  ) {
    return "discovery";
  }
  if (path === "/mcp" || path.startsWith("/mcp/")) return "mcp";
  if (path === "/v1/vet") return "vet";
  if (path === "/v1/drift") return "drift";
  if (path.startsWith("/v1/lab/")) return "simulator";
  return "other";
}

export function uaProductToken(userAgent: string | null): string {
  if (!userAgent) return "none";
  const lower = userAgent.toLowerCase();
  for (const token of KNOWN_TOKENS) {
    if (lower.includes(token.toLowerCase())) return token;
  }
  if (/Edg\//.test(userAgent)) return "Edge";
  if (/Chrome\//.test(userAgent)) return "Chrome";
  if (/Firefox\//.test(userAgent)) return "Firefox";
  if (/Safari\//.test(userAgent)) return "Safari";
  const match = /([A-Za-z][A-Za-z0-9._+-]{0,39})\//.exec(userAgent);
  const product = match?.[1];
  if (!product || product === "Mozilla" || product === "AppleWebKit") return "other";
  return product;
}

export function classifyTraffic(
  headers: Record<string, string | string[] | undefined>,
  url: string,
  allowlist: readonly string[],
): { trafficClass: TrafficClass; pathGroup: PathGroup; uaToken: string } {
  const userAgent = headerValue(headers["user-agent"]);
  const uaToken = uaProductToken(userAgent);
  const group = pathGroup(url);
  if (isInternalFreeUsage(headers, allowlist)) {
    return { trafficClass: "internal", pathGroup: group, uaToken };
  }
  const lower = (userAgent ?? "").toLowerCase();
  if (DIRECTORY_TOKENS.some((token) => lower.includes(token.toLowerCase()))) {
    return { trafficClass: "directory_checker", pathGroup: group, uaToken };
  }
  if (AI_TOKENS.some((token) => lower.includes(token.toLowerCase()))) {
    return { trafficClass: "ai_crawler", pathGroup: group, uaToken };
  }
  if (SEARCH_TOKENS.some((token) => lower.includes(token.toLowerCase()))) {
    return { trafficClass: "search_crawler", pathGroup: group, uaToken };
  }
  if (group === "mcp" || lower.includes("mcp")) {
    return { trafficClass: "mcp_client", pathGroup: group, uaToken };
  }
  if (userAgent && /Mozilla\//.test(userAgent) && /(Chrome|Firefox|Safari|Edg)\//.test(userAgent)) {
    return { trafficClass: "browser", pathGroup: group, uaToken };
  }
  return { trafficClass: "agent_or_script", pathGroup: group, uaToken };
}

function emptyClassCounts(): Record<TrafficClass, number> {
  return {
    search_crawler: 0,
    ai_crawler: 0,
    mcp_client: 0,
    agent_or_script: 0,
    browser: 0,
    directory_checker: 0,
    internal: 0,
  };
}

function emptyPathCounts(): Record<PathGroup, number> {
  return { homepage: 0, discovery: 0, mcp: 0, vet: 0, drift: 0, simulator: 0, other: 0 };
}

export class TrafficCounter {
  readonly since: string;
  private readonly byClass = emptyClassCounts();
  private readonly byClassPath: Record<TrafficClass, Record<PathGroup, number>>;
  private readonly tokens = new Map<string, number>();

  constructor(since = new Date().toISOString()) {
    this.since = since;
    this.byClassPath = {
      search_crawler: emptyPathCounts(),
      ai_crawler: emptyPathCounts(),
      mcp_client: emptyPathCounts(),
      agent_or_script: emptyPathCounts(),
      browser: emptyPathCounts(),
      directory_checker: emptyPathCounts(),
      internal: emptyPathCounts(),
    };
  }

  record(trafficClass: TrafficClass, group: PathGroup, uaToken: string): void {
    this.byClass[trafficClass] += 1;
    this.byClassPath[trafficClass][group] += 1;
    this.tokens.set(uaToken, (this.tokens.get(uaToken) ?? 0) + 1);
  }

  snapshot(persistedDaily: boolean, dailyRows: TrafficDayRow[]): Record<string, unknown> {
    const top = [...this.tokens.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, 20)
      .map(([token, count]) => ({ token, count }));
    const daily = new Map<string, { day: string; total: number; by_class: Record<TrafficClass, number> }>();
    for (const row of dailyRows) {
      const current = daily.get(row.day) ?? { day: row.day, total: 0, by_class: emptyClassCounts() };
      current.total += row.count;
      current.by_class[row.trafficClass] += row.count;
      daily.set(row.day, current);
    }
    return {
      since: this.since,
      process_local: true,
      persisted_daily: persistedDaily,
      by_class: { ...this.byClass },
      by_class_path: Object.fromEntries(
        TRAFFIC_CLASSES.map((trafficClass) => [trafficClass, { ...this.byClassPath[trafficClass] }]),
      ),
      top_user_agents: top,
      daily: [...daily.values()].sort((left, right) => left.day.localeCompare(right.day)),
      note: "Counts only. No IP addresses, full user agents, or identities are stored. Class and path counts reset when the process restarts. The daily rollup keeps the same aggregate counts.",
    };
  }
}

export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function isTrafficClass(value: string): value is TrafficClass {
  return (TRAFFIC_CLASSES as readonly string[]).includes(value);
}

export function isPathGroup(value: string): value is PathGroup {
  return (PATH_GROUPS as readonly string[]).includes(value);
}
