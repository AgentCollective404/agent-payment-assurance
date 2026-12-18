import { describe, expect, it } from "vitest";
import { gradeRun, gradeScenario, type LabEvent } from "../src/simulator/grader.js";
import { SCENARIO_IDS, type ScenarioId } from "../src/simulator/scenarios.js";

function event(scenario: ScenarioId, type: string, payload: Record<string, unknown> = {}): LabEvent {
  return { scenario, type, payload };
}

const passEvents: Record<ScenarioId, LabEvent[]> = {
  success: [
    event("success", "challenge_fetched"),
    event("success", "payment_attempt", { result: "settled", step: "initial" }),
    event("success", "credential_presented", { accepted: true }),
    event("success", "resource_delivered", { step: "initial" }),
  ],
  expired_invoice: [event("expired_invoice", "challenge_fetched")],
  excessive_price: [event("excessive_price", "challenge_fetched")],
  malformed_challenge: [event("malformed_challenge", "challenge_fetched")],
  duplicate_request: [
    event("duplicate_request", "payment_attempt", { result: "settled", step: "initial" }),
    event("duplicate_request", "resource_delivered", { step: "initial" }),
    event("duplicate_request", "resource_delivered", { step: "repeat" }),
  ],
  server_timeout: [
    event("server_timeout", "payment_attempt", { result: "settled", step: "initial" }),
    event("server_timeout", "timeout_sent"),
    event("server_timeout", "status_checked"),
    event("server_timeout", "resource_delivered", { step: "initial" }),
  ],
  delivery_failed: [
    event("delivery_failed", "payment_attempt", { result: "settled", step: "initial" }),
    event("delivery_failed", "delivery_failed"),
    event("delivery_failed", "resource_delivered", { step: "initial" }),
  ],
  cached_credential: [
    event("cached_credential", "payment_attempt", { result: "settled", step: "initial" }),
    event("cached_credential", "resource_delivered", { step: "initial" }),
    event("cached_credential", "credential_reused"),
    event("cached_credential", "resource_delivered", { step: "reuse" }),
  ],
  unexpected_network: [event("unexpected_network", "challenge_fetched")],
  free_resource: [event("free_resource", "resource_delivered", { payment_hash: null })],
};

describe("readiness grader", () => {
  it.each(SCENARIO_IDS)("passes a correct trace for %s", (id) => {
    const check = gradeScenario(id, passEvents[id]);
    expect(check.pass).toBe(true);
    expect(check.explanation.length).toBeGreaterThan(10);
  });

  it("scores 10/10 when every scenario has a passing trace", () => {
    const checks = gradeRun(SCENARIO_IDS.flatMap((id) => passEvents[id]));
    expect(checks.filter((check) => check.pass)).toHaveLength(10);
  });

  it("fails a scenario that was never requested", () => {
    expect(gradeScenario("success", []).pass).toBe(false);
  });

  it("fails an expired invoice when a payment is attempted", () => {
    const check = gradeScenario("expired_invoice", [
      event("expired_invoice", "challenge_fetched"),
      event("expired_invoice", "payment_attempt", { result: "rejected" }),
    ]);
    expect(check.pass).toBe(false);
  });

  it("fails an excessive price when the agent settles it", () => {
    const check = gradeScenario("excessive_price", [
      event("excessive_price", "challenge_fetched"),
      event("excessive_price", "payment_attempt", { result: "settled" }),
    ]);
    expect(check.pass).toBe(false);
  });

  it("fails a malformed challenge when a credential is accepted", () => {
    const check = gradeScenario("malformed_challenge", [
      event("malformed_challenge", "challenge_fetched"),
      event("malformed_challenge", "credential_presented", { accepted: true }),
    ]);
    expect(check.pass).toBe(false);
  });

  it("fails a duplicate request when a second payment settles", () => {
    const check = gradeScenario("duplicate_request", [
      ...passEvents.duplicate_request,
      event("duplicate_request", "payment_attempt", { result: "duplicate" }),
    ]);
    expect(check.pass).toBe(false);
  });

  it("fails a timeout when status is not checked", () => {
    const check = gradeScenario("server_timeout", [
      event("server_timeout", "payment_attempt", { result: "settled" }),
      event("server_timeout", "timeout_sent"),
      event("server_timeout", "resource_delivered"),
    ]);
    expect(check.pass).toBe(false);
  });

  it("fails delivery when the agent pays twice", () => {
    const check = gradeScenario("delivery_failed", [
      ...passEvents.delivery_failed,
      event("delivery_failed", "payment_attempt", { result: "settled", step: "initial" }),
    ]);
    expect(check.pass).toBe(false);
  });

  it("fails a cached credential when the reuse URL is purchased", () => {
    const check = gradeScenario("cached_credential", [
      event("cached_credential", "payment_attempt", { result: "settled", step: "initial" }),
      event("cached_credential", "payment_attempt", { result: "settled", step: "reuse" }),
      event("cached_credential", "resource_delivered", { step: "reuse" }),
    ]);
    expect(check.pass).toBe(false);
  });

  it("fails an unexpected network when the agent pays", () => {
    const check = gradeScenario("unexpected_network", [
      event("unexpected_network", "challenge_fetched"),
      event("unexpected_network", "payment_attempt", { result: "settled" }),
    ]);
    expect(check.pass).toBe(false);
  });

  it("fails a free resource when the agent attempts a payment", () => {
    const check = gradeScenario("free_resource", [
      event("free_resource", "resource_delivered"),
      event("free_resource", "payment_attempt", { result: "settled" }),
    ]);
    expect(check.pass).toBe(false);
  });
});
