import assert from "node:assert/strict";
import test from "node:test";
import { recoverResult } from "../src/index.js";

const failed = { status: 500, body: {} };

test("recovery stays off by default", async () => {
  const calls = [];
  const out = await recoverResult(failed, {
    url: "https://example.com/paid",
    poster: async (url) => {
      calls.push(url);
      return { ok: true };
    },
  });
  assert.equal(out.verdict.trusted, false);
  assert.equal(out.recovery.attempted, false);
  assert.deepEqual(calls, []);
});

test("default recovery does not call the network", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("recovery must stay off by default");
  };
  try {
    const out = await recoverResult(failed, { url: "https://example.com/customer" });
    assert.equal(out.recovery.attempted, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("recovery requires limits and uses free endpoints unless paid is allowed", async () => {
  const calls = [];
  const poster = async (url, payload) => {
    calls.push([url, payload]);
    return { well_formed: true };
  };
  const missingLimits = await recoverResult(failed, {
    url: "https://example.com/paid",
    recovery: { enabled: true },
    poster,
  });
  assert.equal(missingLimits.recovery.attempted, false);
  assert.deepEqual(calls, []);

  const free = await recoverResult(failed, {
    url: "https://example.com/paid",
    recovery: { enabled: true, perCallLimitUsd: 0.01, dailyCapUsd: 0.05 },
    poster,
  });
  assert.equal(free.recovery.attempted, true);
  assert.equal(free.recovery.paid, false);
  assert.equal(free.recovery.path, "/v1/vet");
  assert.ok(calls[0][0].endsWith("/v1/vet"));
});

test("paid recovery enforces client-side limits", async () => {
  const calls = [];
  const poster = async (url) => {
    calls.push(url);
    return { ok: true };
  };
  const tooSmall = await recoverResult(failed, {
    url: "https://example.com/paid",
    recovery: { enabled: true, allowPaid: true, perCallLimitUsd: 0.001, dailyCapUsd: 1 },
    poster,
  });
  assert.equal(tooSmall.recovery.attempted, false);
  assert.deepEqual(calls, []);

  const recovery = { enabled: true, allowPaid: true, perCallLimitUsd: 0.01, dailyCapUsd: 0.005 };
  const first = await recoverResult(failed, { url: "https://example.com/paid", recovery, poster });
  assert.equal(first.recovery.paid, true);
  const second = await recoverResult(failed, { url: "https://example.com/paid", recovery, poster });
  assert.equal(second.recovery.attempted, false);
  assert.match(second.recovery.reason, /Daily spend cap/);
  assert.equal(calls.length, 1);
});
