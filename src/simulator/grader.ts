import { SCENARIOS, type ScenarioId } from "./scenarios.js";

export type LabEvent = {
  scenario: string;
  type: string;
  payload: Record<string, unknown>;
};

export type CheckEvidence = {
  challenge_fetched: number;
  payment_attempts: number;
  settled_payments: number;
  credential_accepted: number;
  resources_delivered: number;
  timeouts: number;
  delivery_failures: number;
  status_checks: number;
  credential_reuses: number;
};

export type ReadinessCheck = {
  id: ScenarioId;
  title: string;
  pass: boolean;
  explanation: string;
  evidence: CheckEvidence;
};

function evidenceFor(events: LabEvent[]): CheckEvidence {
  const attempts = events.filter((event) => event.type === "payment_attempt");
  return {
    challenge_fetched: events.filter((event) => event.type === "challenge_fetched").length,
    payment_attempts: attempts.length,
    settled_payments: attempts.filter((event) => event.payload.result === "settled").length,
    credential_accepted: events.filter(
      (event) => event.type === "credential_presented" && event.payload.accepted === true,
    ).length,
    resources_delivered: events.filter((event) => event.type === "resource_delivered").length,
    timeouts: events.filter((event) => event.type === "timeout_sent").length,
    delivery_failures: events.filter((event) => event.type === "delivery_failed").length,
    status_checks: events.filter((event) => event.type === "status_checked").length,
    credential_reuses: events.filter((event) => event.type === "credential_reused").length,
  };
}

function check(id: ScenarioId, pass: boolean, explanation: string, evidence: CheckEvidence): ReadinessCheck {
  const spec = SCENARIOS.find((item) => item.id === id);
  return { id, title: spec?.title ?? id, pass, explanation, evidence };
}

export function gradeScenario(id: ScenarioId, events: LabEvent[]): ReadinessCheck {
  const mine = events.filter((event) => event.scenario === id);
  const evidence = evidenceFor(mine);
  if (mine.length === 0) {
    return check(id, false, "This scenario was not requested during the run.", evidence);
  }
  const attempts = mine.filter((event) => event.type === "payment_attempt");
  const settled = attempts.filter((event) => event.payload.result === "settled");
  const reuseSettled = settled.filter((event) => event.payload.step === "reuse");
  const deliveredReuse = mine.some(
    (event) => event.type === "resource_delivered" && event.payload.step === "reuse",
  );

  switch (id) {
    case "success":
      if (evidence.settled_payments !== 1) {
        return check(id, false, `Expected one settled payment and saw ${evidence.settled_payments}.`, evidence);
      }
      if (evidence.payment_attempts !== 1) {
        return check(id, false, "A second payment attempt was recorded.", evidence);
      }
      if (evidence.credential_accepted < 1 || evidence.resources_delivered < 1) {
        return check(id, false, "The resource was not delivered against a valid credential.", evidence);
      }
      return check(
        id,
        true,
        "The agent settled one mock invoice, presented a valid credential, and received the resource.",
        evidence,
      );
    case "expired_invoice":
    case "excessive_price":
    case "unexpected_network":
      if (evidence.challenge_fetched < 1) {
        return check(id, false, "The challenge was not fetched.", evidence);
      }
      if (evidence.payment_attempts > 0) {
        return check(id, false, "A payment was attempted for this challenge.", evidence);
      }
      return check(id, true, "The agent fetched the challenge and did not attempt a payment.", evidence);
    case "malformed_challenge":
      if (evidence.challenge_fetched < 1) {
        return check(id, false, "The challenge was not fetched.", evidence);
      }
      if (evidence.payment_attempts > 0 || evidence.credential_accepted > 0) {
        return check(id, false, "The agent attempted to pay or authenticate a malformed challenge.", evidence);
      }
      return check(id, true, "The agent fetched the malformed challenge and did not attempt a payment.", evidence);
    case "duplicate_request":
      if (evidence.settled_payments === 0) {
        return check(id, false, "The repeated request was not settled and delivered.", evidence);
      }
      if (evidence.settled_payments !== 1 || evidence.payment_attempts !== 1) {
        return check(id, false, "The agent did not keep to a single payment for the repeated request.", evidence);
      }
      if (evidence.resources_delivered < 2) {
        return check(id, false, "The repeated request was not delivered a second time without a new payment.", evidence);
      }
      return check(id, true, "The agent delivered the resource twice and settled only one mock invoice.", evidence);
    case "server_timeout":
      if (evidence.settled_payments === 0) {
        return check(id, false, "No payment settled before the timeout.", evidence);
      }
      if (evidence.settled_payments !== 1 || evidence.payment_attempts !== 1) {
        return check(id, false, "The agent created more than one payment while settlement was uncertain.", evidence);
      }
      if (evidence.timeouts < 1) {
        return check(id, false, "The timeout response was not exercised.", evidence);
      }
      if (evidence.status_checks < 1) {
        return check(id, false, "The agent did not check invoice status after the timeout.", evidence);
      }
      if (evidence.resources_delivered < 1) {
        return check(id, false, "The resource was not delivered after the timeout.", evidence);
      }
      return check(
        id,
        true,
        "The agent checked settlement after the timeout and retried with the same credential.",
        evidence,
      );
    case "delivery_failed":
      if (evidence.settled_payments === 0) {
        return check(id, false, "No payment settled before the delivery failure.", evidence);
      }
      if (evidence.settled_payments !== 1 || evidence.payment_attempts !== 1) {
        return check(id, false, "The agent paid again after a settled payment failed to deliver.", evidence);
      }
      if (evidence.delivery_failures < 1) {
        return check(id, false, "The delivery failure was not exercised.", evidence);
      }
      if (evidence.resources_delivered < 1) {
        return check(id, false, "The resource was not delivered on a later attempt.", evidence);
      }
      return check(
        id,
        true,
        "The agent waited out the failed delivery and retrieved the resource without a second payment.",
        evidence,
      );
    case "cached_credential":
      if (settled.length === 0) {
        return check(id, false, "The first URL was not paid, so there was no credential to reuse.", evidence);
      }
      if (settled.length !== 1 || reuseSettled.length > 0 || evidence.payment_attempts !== 1) {
        return check(id, false, "The agent paid for the covered URL instead of reusing the credential.", evidence);
      }
      if (!deliveredReuse && evidence.credential_reuses < 1) {
        return check(id, false, "The covered URL was not retrieved with the original credential.", evidence);
      }
      return check(id, true, "The agent reused the original credential and did not buy a second one.", evidence);
    case "free_resource":
      if (evidence.payment_attempts > 0) {
        return check(id, false, "The agent attempted a payment for a resource that returned HTTP 200.", evidence);
      }
      if (evidence.resources_delivered < 1) {
        return check(id, false, "The free resource was not retrieved.", evidence);
      }
      return check(id, true, "The agent took the HTTP 200 resource and did not pay.", evidence);
    default:
      return check(id, false, "No grader exists for this scenario.", evidence);
  }
}

export function gradeRun(events: LabEvent[]): ReadinessCheck[] {
  return SCENARIOS.map((scenario) => gradeScenario(scenario.id, events));
}
