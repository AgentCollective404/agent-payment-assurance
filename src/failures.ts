import type { CheckFailureReason } from "./scan/failure.js";

export type FailureCounts = Record<CheckFailureReason, number> & { total: number };

export type FailureSnapshot = {
  process_local: true;
  since: string;
  dns_failed: number;
  timeout: number;
  tls_error: number;
  unreachable: number;
  total: number;
  excluded: string;
  note: string;
};

const EMPTY: Record<CheckFailureReason, number> = {
  dns_failed: 0,
  timeout: 0,
  tls_error: 0,
  unreachable: 0,
};

/** Process-local category counts. No URL, IP, or payload is stored. */
export class FailureCounter {
  readonly since: string;
  private readonly counts: Record<CheckFailureReason, number> = { ...EMPTY };

  constructor(since = new Date().toISOString()) {
    this.since = since;
  }

  record(reason: CheckFailureReason): void {
    this.counts[reason] += 1;
  }

  snapshot(): FailureSnapshot {
    const total = this.counts.dns_failed + this.counts.timeout + this.counts.tls_error + this.counts.unreachable;
    return {
      process_local: true,
      since: this.since,
      dns_failed: this.counts.dns_failed,
      timeout: this.counts.timeout,
      tls_error: this.counts.tls_error,
      unreachable: this.counts.unreachable,
      total,
      excluded:
        "Counts omit requests marked with x-tavern-internal or x-tavern-test, and allowlisted internal clients.",
      note: "Category counts only. URLs, IP addresses, and request payloads are not stored. Counts reset when the process restarts.",
    };
  }
}

export function isExcludedFailureTraffic(
  headers: Record<string, string | string[] | undefined>,
  internal: boolean,
): boolean {
  if (internal) return true;
  const marker = headers["x-tavern-test"];
  const value = Array.isArray(marker) ? marker[0] : marker;
  return typeof value === "string" && ["1", "true", "yes", "on"].includes(value.toLowerCase());
}
