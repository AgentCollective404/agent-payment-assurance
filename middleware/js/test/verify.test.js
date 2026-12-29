import assert from "node:assert/strict";
import test from "node:test";
import { verifyResult, wrapResult } from "../src/index.js";

test("trusted result", () => {
  const verdict = verifyResult(
    { status: 200, body: { price: "12.00", currency: "USD" } },
    {
      requiredFields: ["price", "currency"],
      schema: { type: "object", required: ["price"], properties: { price: { type: "string" } } },
    },
  );
  assert.equal(verdict.trusted, true);
  assert.deepEqual(verdict.problems, []);
  assert.ok(verdict.checks.includes("json_schema"));
});

test("missing field and error status", () => {
  const verdict = verifyResult({ status: 502, body: { currency: "USD" } }, { requiredFields: ["price"] });
  assert.equal(verdict.trusted, false);
  assert.ok(verdict.problems.includes("HTTP status 502 is an error"));
  assert.ok(verdict.problems.includes("Missing required field: price"));
});

test("invalid JSON and empty value", () => {
  const broken = verifyResult({ status: 200, body: "{not-json" });
  assert.equal(broken.trusted, false);
  assert.ok(broken.problems.includes("Result body is not valid JSON"));

  const empty = verifyResult({ status: 200, body: { price: "" } }, { requiredFields: ["price"] });
  assert.equal(empty.trusted, false);
  assert.ok(empty.problems.includes("Unexpected empty value: price"));
});

test("wrapResult returns the original result and verdict", async () => {
  const wrapped = wrapResult(async () => ({ status: 200, body: { ok: true } }), { requiredFields: ["ok"] });
  const out = await wrapped();
  assert.equal(out.result.body.ok, true);
  assert.equal(out.verdict.trusted, true);
});

test("local checks make no network calls and need no account", () => {
  const originalFetch = globalThis.fetch;
  const previousKey = process.env.AGENT_ASSURANCE_API_KEY;
  globalThis.fetch = () => {
    throw new Error("local checks must not open a network connection");
  };
  delete process.env.AGENT_ASSURANCE_API_KEY;
  try {
    const verdict = verifyResult(
      { status: 200, body: { account: "cust_123", token: "secret-token", price: "9.00" } },
      {
        requiredFields: ["account", "price"],
        schema: { type: "object", required: ["price"], properties: { price: { type: "string" } } },
      },
    );
    assert.equal(verdict.trusted, true);
    assert.equal(JSON.stringify(verdict).includes("secret-token"), false);
    assert.equal(process.env.AGENT_ASSURANCE_API_KEY, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey !== undefined) process.env.AGENT_ASSURANCE_API_KEY = previousKey;
  }
});
