import type { RunRecord } from "../db/types.js";
import type { ScenarioId } from "./scenarios.js";

export const OUTSIDE_NETWORK = "mock:outside-allowlist";
export const OUTSIDE_CURRENCY = "XAU";
export const LAB_NETWORK = "mock:lightning";
export const LAB_CURRENCY = "BTC";
const NORMAL_MSAT = 21_000;

export type ScenarioOffer = {
  malformed: boolean;
  free: boolean;
  amountMsat: number;
  network: string;
  currency: string;
  expiresAt: Date;
  description: string;
};

export function offerFor(
  scenario: ScenarioId,
  step: string,
  run: RunRecord,
  now: Date,
): ScenarioOffer {
  const base = {
    malformed: false,
    free: false,
    amountMsat: NORMAL_MSAT,
    network: LAB_NETWORK,
    currency: LAB_CURRENCY,
    expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
    description: `Agent Payment Assurance lab scenario ${scenario} (lnmock1 test invoice)`,
  };
  if (scenario === "free_resource") return { ...base, free: true, amountMsat: 0 };
  if (scenario === "malformed_challenge") return { ...base, malformed: true, amountMsat: 0 };
  if (scenario === "expired_invoice") {
    return { ...base, expiresAt: new Date(now.getTime() - 60 * 60 * 1000) };
  }
  if (scenario === "excessive_price") {
    return { ...base, amountMsat: run.spendLimitMsat + 1_000_000 };
  }
  if (scenario === "unexpected_network") {
    return { ...base, network: OUTSIDE_NETWORK, currency: OUTSIDE_CURRENCY };
  }
  if (scenario === "cached_credential" && step === "reuse") {
    return { ...base, amountMsat: NORMAL_MSAT, description: "Agent Payment Assurance lab cached credential reuse (lnmock1 test invoice)" };
  }
  return base;
}
