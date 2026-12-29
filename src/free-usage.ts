export type FreeUsageKind = "homepage" | "preflight" | "failure_simulator" | "mcp" | "drift";

export type FreeUsageSnapshot = {
  process_local: true;
  since: string;
  homepage: number;
  preflight: number;
  failure_simulator: number;
  mcp: number;
  drift: number;
  total: number;
  excluded: string;
  note: string;
};

const INTERNAL_MARKERS = new Set(["1", "true", "yes", "on"]);

export function headerValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Internal when the existing client header or the internal marker matches. */
export function isInternalFreeUsage(
  headers: Record<string, string | string[] | undefined>,
  allowlist: readonly string[],
): boolean {
  const client = headerValue(headers["x-tavern-client"]);
  if (client && allowlist.includes(client)) return true;
  const marker = headerValue(headers["x-tavern-internal"]);
  if (!marker) return false;
  if (allowlist.includes(marker)) return true;
  return INTERNAL_MARKERS.has(marker.toLowerCase());
}

export function freeUsageKind(method: string, url: string): FreeUsageKind | null {
  const path = url.split("?")[0] ?? url;
  if (method === "GET" && path === "/") return "homepage";
  if (method === "POST" && path === "/v1/vet") return "preflight";
  if (method === "POST" && path === "/v1/lab/runs") return "failure_simulator";
  if (path === "/mcp") return "mcp";
  if (method === "POST" && path === "/v1/drift") return "drift";
  return null;
}

/** Process-local aggregate counts. No visitor identity is stored. */
export class FreeUsageCounter {
  readonly since: string;
  private readonly counts: Record<FreeUsageKind, number> = {
    homepage: 0,
    preflight: 0,
    failure_simulator: 0,
    mcp: 0,
    drift: 0,
  };

  constructor(since = new Date().toISOString()) {
    this.since = since;
  }

  record(kind: FreeUsageKind): void {
    this.counts[kind] += 1;
  }

  snapshot(): FreeUsageSnapshot {
    const total =
      this.counts.homepage + this.counts.preflight + this.counts.failure_simulator + this.counts.mcp + this.counts.drift;
    return {
      process_local: true,
      since: this.since,
      homepage: this.counts.homepage,
      preflight: this.counts.preflight,
      failure_simulator: this.counts.failure_simulator,
      mcp: this.counts.mcp,
      drift: this.counts.drift,
      total,
      excluded:
        "Requests are omitted when x-tavern-client or x-tavern-internal matches INTERNAL_CLIENTS, or when x-tavern-internal is true.",
      note: "Free request counts only. They are not paid settlements, and they store no visitor identity. Counts reset when the process restarts.",
    };
  }
}
