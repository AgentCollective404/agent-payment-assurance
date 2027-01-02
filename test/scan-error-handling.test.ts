import { describe, expect, it } from "vitest";
import { buildApp } from "../src/build-app.js";
import { createTestConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import { SsrfError } from "../src/http/errors.js";
import { classifyFetchFailure, CheckFailedError } from "../src/scan/failure.js";
import { createSafeFetcher, type ChallengeFetcher, type FetchedChallenge } from "../src/scan/fetch.js";
import { quickScan } from "../src/checks.js";

const TARGET = "https://merchant.example/paid";

function fetched(overrides: Partial<FetchedChallenge> = {}): FetchedChallenge {
  return {
    url: TARGET,
    finalUrl: TARGET,
    status: 402,
    headers: {
      "payment-required": Buffer.from(
        JSON.stringify({
          x402Version: 2,
          accepts: [{ scheme: "exact", network: "eip155:8453", asset: "USDC", amount: "1000", payTo: "0xabc" }],
        }),
      ).toString("base64"),
    },
    body: "",
    truncated: false,
    latencyMs: 1,
    tls: { used: true, certificate_valid: true, valid_to: null, valid_from: null, error: null },
    method: "GET",
    ...overrides,
  };
}

function coded(code: string, message = code): Error {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  return error;
}

async function appWith(fetcher: ChallengeFetcher) {
  const config = createTestConfig({ publicBaseUrl: "http://127.0.0.1:8787" });
  const store = createMemoryStore();
  const app = await buildApp({ config, store, runtime: { publicBaseUrl: config.publicBaseUrl }, fetcher });
  return {
    app,
    close: async () => {
      await app.close();
      await store.close();
    },
  };
}

describe("scan failure classification", () => {
  it("maps DNS, timeout, TLS, and unreachable errors", () => {
    expect(classifyFetchFailure(coded("ENOTFOUND", "getaddrinfo ENOTFOUND merchant.example"))).toBe("dns_failed");
    expect(classifyFetchFailure(new SsrfError("dns_failed", "lookup failed"))).toBe("dns_failed");
    expect(classifyFetchFailure(coded("UND_ERR_CONNECT_TIMEOUT", "Connect Timeout Error"))).toBe("timeout");
    expect(classifyFetchFailure(coded("CERT_HAS_EXPIRED", "certificate has expired"))).toBe("tls_error");
    expect(classifyFetchFailure(coded("ECONNREFUSED", "connect ECONNREFUSED"))).toBe("unreachable");
    expect(classifyFetchFailure(new CheckFailedError("tls_error", "The TLS handshake failed."))).toBe("tls_error");
  });

  it("classifies certificate hostname or altname mismatch as tls_error", () => {
    const mismatch = coded(
      "ERR_TLS_CERT_ALTNAME_INVALID",
      "Hostname/IP does not match certificate's altnames: Host: wrong.host.badssl.com. is not in the cert's altnames: DNS:*.badssl.com, DNS:badssl.com",
    );
    expect(classifyFetchFailure(mismatch)).toBe("tls_error");
    expect(classifyFetchFailure(coded("HOSTNAME_MISMATCH", "certificate altname mismatch"))).toBe("tls_error");
  });
});

describe("structured could-not-check results", () => {
  it.each([
    ["dns_failed", coded("ENOTFOUND", "getaddrinfo ENOTFOUND merchant.example")],
    ["timeout", coded("ETIMEDOUT", "connect ETIMEDOUT")],
    ["tls_error", coded("CERT_HAS_EXPIRED", "certificate has expired")],
    [
      "tls_error",
      coded(
        "ERR_TLS_CERT_ALTNAME_INVALID",
        "Hostname/IP does not match certificate's altnames: Host: wrong.host.example. is not in the cert's altnames: DNS:*.example, DNS:example",
      ),
    ],
    ["unreachable", coded("ECONNREFUSED", "connect ECONNREFUSED")],
  ] as const)("returns a structured scan result for %s", async (reason, error) => {
    const harness = await appWith(async () => {
      throw error;
    });
    const scan = await harness.app.inject({ method: "POST", url: "/v1/scan", payload: { url: TARGET } });
    expect(scan.statusCode).toBe(200);
    expect(scan.json()).toMatchObject({
      check_status: "could_not_check",
      failure_reason: reason,
      http_status: 0,
      well_formed: false,
      payment_determination: "could_not_determine",
      paid: false,
    });
    expect(scan.json().payment_determination_reason).toContain("could not check this site");
    expect(scan.json().issues.some((issue: { code: string }) => issue.code === "could_not_check")).toBe(true);

    const vet = await harness.app.inject({ method: "POST", url: "/v1/vet", payload: { url: TARGET } });
    expect(vet.statusCode).toBe(200);
    expect(vet.json().check_status).toBe("could_not_check");
    expect(vet.json().failure_reason).toBe(reason);
    expect(vet.json().risks.some((risk: { code: string }) => risk.code === "no_payment_challenge")).toBe(false);

    const drift = await harness.app.inject({
      method: "POST",
      url: "/v1/drift",
      payload: { url: TARGET, expected_amount: "1000" },
    });
    expect(drift.statusCode).toBe(200);
    expect(drift.json().check_status).toBe("could_not_check");
    expect(drift.json().failure_reason).toBe(reason);
    expect(drift.json().payment_determination).toBe("could_not_determine");
    await harness.close();
  });

  it("keeps SSRF blocks as 400 responses", async () => {
    const harness = await appWith(async () => fetched());
    const blocked = await harness.app.inject({
      method: "POST",
      url: "/v1/scan",
      payload: { url: "http://127.0.0.1/paid" },
    });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().title).toBe("URL blocked");
    await harness.close();
  });

  it("returns a successful checked result when the fetch works", async () => {
    const report = await quickScan(async () => fetched(), TARGET, new Date("2027-01-01T00:00:00.000Z"));
    expect(report.check_status).toBe("checked");
    expect(report.failure_reason).toBeNull();
    expect(report.well_formed).toBe(true);
  });

  it("classifies a real DNS failure from the safe fetcher", async () => {
    const fetcher = createSafeFetcher({ timeoutMs: 2000, maxBytes: 1024 });
    await expect(fetcher("https://no-such-host-agent-assurance.invalid/paid")).rejects.toMatchObject({
      name: "CheckFailedError",
      reason: "dns_failed",
    });
  });
});

describe("funnel accounting and failure counters", () => {
  it("counts could-not-check as incomplete and records category counts without URLs", async () => {
    const harness = await appWith(async () => {
      throw coded("ENOTFOUND", "getaddrinfo ENOTFOUND merchant.example");
    });
    const client = { "user-agent": "assurance-client/1.0" };
    const failed = await harness.app.inject({
      method: "POST",
      url: "/v1/vet",
      headers: client,
      payload: { url: TARGET },
    });
    expect(failed.statusCode).toBe(200);
    expect(failed.json().check_status).toBe("could_not_check");

    await harness.app.inject({
      method: "POST",
      url: "/v1/scan",
      headers: { ...client, "x-tavern-internal": "true" },
      payload: { url: TARGET },
    });
    await harness.app.inject({
      method: "POST",
      url: "/v1/drift",
      headers: { ...client, "x-tavern-test": "true" },
      payload: { url: TARGET, expected_amount: "1" },
    });

    const experiments = await harness.app.inject({ method: "GET", url: "/v1/experiments" });
    const body = experiments.json();
    expect(body.funnel.commercial.successful_executions).toBe(0);
    expect(body.funnel.commercial.stages.technical_success).toBe(0);
    expect(body.funnel.commercial.by_outcome.inconclusive).toBe(1);
    expect(body.funnel.internal.by_outcome.inconclusive).toBe(1);
    expect(body.funnel.test.by_outcome.inconclusive).toBe(1);
    expect(body.failures).toMatchObject({
      process_local: true,
      dns_failed: 1,
      timeout: 0,
      tls_error: 0,
      unreachable: 0,
      total: 1,
    });
    const serialized = JSON.stringify(body.failures);
    expect(serialized).not.toContain(TARGET);
    expect(serialized).not.toContain("merchant.example");
    expect(serialized).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
    await harness.close();
  });

  it("still counts a completed scan as a successful execution", async () => {
    const harness = await appWith(async () => fetched());
    const ok = await harness.app.inject({
      method: "POST",
      url: "/v1/vet",
      headers: { "user-agent": "assurance-client/1.0" },
      payload: { url: TARGET },
    });
    expect(ok.json().check_status).toBe("checked");
    const experiments = await harness.app.inject({ method: "GET", url: "/v1/experiments" });
    expect(experiments.json().funnel.commercial.successful_executions).toBe(1);
    expect(experiments.json().failures.total).toBe(0);
    await harness.close();
  });

  it("returns structured MCP results for scan and drift fetch failures", async () => {
    const harness = await appWith(async () => {
      throw coded("ECONNREFUSED", "connect ECONNREFUSED");
    });
    const init = await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers: { accept: "application/json, text/event-stream" },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "vitest", version: "0" } },
      },
    });
    const session = String(init.headers["mcp-session-id"]);
    const headers = {
      accept: "application/json, text/event-stream",
      "mcp-session-id": session,
      "mcp-protocol-version": "2025-11-25",
      "user-agent": "assurance-client/1.0",
    };
    const scan = await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers,
      payload: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "scan_endpoint", arguments: { url: TARGET } },
      },
    });
    expect(scan.statusCode).toBe(200);
    expect(scan.body).not.toContain('"isError":true');
    expect(scan.body).toContain("could_not_check");
    expect(scan.body).toContain("unreachable");

    const drift = await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers,
      payload: {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "check_catalog_drift", arguments: { url: TARGET, expected_amount: "1" } },
      },
    });
    expect(drift.body).toContain("could_not_check");
    const experiments = await harness.app.inject({ method: "GET", url: "/v1/experiments" });
    expect(experiments.json().funnel.commercial.successful_executions).toBe(0);
    expect(experiments.json().funnel.commercial.by_outcome.inconclusive).toBeGreaterThanOrEqual(2);
    expect(experiments.json().failures.unreachable).toBeGreaterThanOrEqual(2);
    await harness.close();
  });
});

describe("concrete https examples", () => {
  it("includes an https example in validation errors, llms.txt, and MCP descriptions", async () => {
    const harness = await appWith(async () => fetched());
    const missing = await harness.app.inject({ method: "POST", url: "/v1/scan", payload: {} });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().detail).toContain("https://merchant.example/paid");

    const invalid = await harness.app.inject({ method: "POST", url: "/v1/vet", payload: { url: "not-a-url" } });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().detail).toContain("https://merchant.example/paid");

    const llms = await harness.app.inject({ method: "GET", url: "/llms.txt" });
    expect(llms.body).toContain("https://merchant.example/paid");

    const init = await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers: { accept: "application/json, text/event-stream" },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "vitest", version: "0" } },
      },
    });
    const listed = await harness.app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        accept: "application/json, text/event-stream",
        "mcp-session-id": String(init.headers["mcp-session-id"]),
        "mcp-protocol-version": "2025-11-25",
      },
      payload: { jsonrpc: "2.0", id: 2, method: "tools/list" },
    });
    expect(listed.body).toContain("https://merchant.example/paid");
    await harness.close();
  });
});
