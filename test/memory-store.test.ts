import { describe, expect, it } from "vitest";
import { createStore } from "../src/db/create-store.js";
import { createJsMemoryStore } from "../src/db/memory-store.js";
import { createTestConfig } from "../src/config.js";

describe("in-memory store fallback", () => {
  it("keeps a run when the native store cannot load", async () => {
    const store = await createStore(createTestConfig(), async () => {
      throw new Error("Could not locate the bindings file");
    });
    await store.createRun({
      id: "run_mem",
      createdAt: "2026-12-16T00:00:00.000Z",
      spendLimitMsat: 1000,
      acceptedNetworks: ["mock:lightning"],
      label: null,
      finishedAt: null,
    });
    await store.appendEvent({
      runId: "run_mem",
      scenario: "success",
      type: "challenge_fetched",
      payload: { step: "initial" },
      createdAt: "2026-12-16T00:00:01.000Z",
    });
    expect((await store.getRun("run_mem"))?.spendLimitMsat).toBe(1000);
    expect(await store.listEvents("run_mem")).toHaveLength(1);
    await store.close();
  });

  it("settles an invoice without sqlite", async () => {
    const store = createJsMemoryStore();
    await store.insertInvoice({
      paymentHash: "ab".repeat(32),
      preimage: "cd".repeat(32),
      runId: null,
      scenario: null,
      step: "initial",
      service: "lab:success",
      amountMsat: 21000,
      network: "mock:lightning",
      currency: "BTC",
      invoice: "lnmock1example",
      macaroon: "mac",
      caveats: [],
      requestHash: null,
      expiresAt: "2026-12-16T01:00:00.000Z",
      state: "pending",
      settledAt: null,
      usesRemaining: 1,
      createdAt: "2026-12-16T00:00:00.000Z",
    });
    expect(await store.decrementUse("ab".repeat(32))).toBe(true);
    expect(await store.decrementUse("ab".repeat(32))).toBe(false);
    await store.markSettled("ab".repeat(32), "2026-12-16T00:01:00.000Z");
    expect((await store.getInvoice("ab".repeat(32)))?.state).toBe("settled");
    await store.close();
  });
});
