import type { AppConfig } from "./config.js";
import type { ExperimentActor, ExperimentRecord } from "./db/types.js";

export function experimentCatalog(config: AppConfig): Record<string, unknown> {
  const prices = config.prices;
  return {
    failure_simulator: { price_sats: 0, billing: "free", funds: "mock" },
    preflight: { price_sats: prices.preflightSats, billing: prices.preflightSats === 0 ? "free" : "per_call" },
    catalog_drift: { price_sats: 0, billing: "free", funds: "none" },
    advanced_verification: { price_sats: prices.advancedSats, billing: "per_call" },
    live_test: { price_sats: prices.liveTestSats, billing: "per_call" },
    deep_diagnostics: { price_sats: prices.deepDiagnosticsSats, billing: "per_call" },
    regression_report: { price_sats: prices.regressionSats, billing: "per_report" },
    merchant_compatibility: { price_sats: null, billing: "experiment_record" },
    monitoring: { price_sats: prices.monitoringSatsPerMonth, billing: "monthly", running: false },
    contribution: { price_sats: null, billing: "voluntary", accepted: false },
  };
}

export function classifyActor(source: string | null, simulated: boolean, allowlist: readonly string[]): ExperimentActor {
  if (simulated) return "test";
  if (source && allowlist.includes(source)) return "internal";
  return "external";
}

export function summarizeExperiments(rows: ExperimentRecord[]): Record<string, unknown> {
  const external = rows.filter((row) => row.actor === "external" && !row.simulated && !row.cached && row.amountMsat > 0);
  const settledMsat = external.reduce((sum, row) => sum + row.amountMsat, 0);
  const simulatedExcluded = rows.filter((row) => row.simulated).reduce((sum, row) => sum + row.amountMsat, 0);
  const internalExcluded = rows.filter((row) => row.actor === "internal").length;
  const byHash = new Map<string, number>();
  for (const row of external) {
    if (!row.requestHash) continue;
    byHash.set(row.requestHash, (byHash.get(row.requestHash) ?? 0) + 1);
  }
  const repeat = [...byHash.values()].filter((count) => count > 1).length;
  return {
    process_local: true,
    external_settled_count: external.length,
    external_settled_msat: settledMsat,
    simulated_excluded_msat: simulatedExcluded,
    internal_excluded_count: internalExcluded,
    repeat_request_hashes: repeat,
    conversion: null,
    cost_of_service_msat: null,
    net_contribution_msat: null,
    limitations:
      "Totals count only this process. Simulated settlements and internal clients are excluded from external_settled_msat. Cost of service is not measured, so net contribution is not computed.",
  };
}
