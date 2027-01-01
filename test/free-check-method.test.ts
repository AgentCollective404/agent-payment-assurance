import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/build-app.js";
import { createTestConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import { createSafeFetcher, normalizeProbe, type ChallengeFetcher, type FetchedChallenge } from "../src/scan/fetch.js";
import { inspectFetch } from "../src/scan/inspect.js";
import { SsrfError } from "../src/http/errors.js";

const TARGET = "https://merchant.example/paid";

function fetched(overrides: Partial<FetchedChallenge>): FetchedChallenge {
  return {
    url: TARGET,
    finalUrl: TARGET,
    status: 404,
    headers: {},
    body: "",
    truncated: false,
    latencyMs: 1,
    tls: { used: true, certificate_valid: true, valid_to: null, valid_from: null, error: null },
    method: "GET",
    ...overrides,
  };
}

async function appWith(fetcher: ChallengeFetcher) {
  const config = createTestConfig({ publicBaseUrl: "http://127.0.0.1:8787" });
  const store = createMemoryStore();
  const app = await buildApp({ config, store, runtime: { publicBaseUrl: config.publicBaseUrl }, fetcher });
  return { app, store };
}

describe("free check method handling", () => {
  it("reports could not determine when GET gets 404 from a POST-only paid endpoint", async () => {
    const fetcher: ChallengeFetcher = async (_url, probe) => {
      if ((probe?.method ?? "GET") === "POST") {
        return fetched({
          status: 402,
          method: "POST",
          headers: {
            "payment-required": Buffer.from(
              JSON.stringify({
                x402Version: 2,
                accepts: [{ scheme: "exact", network: "eip155:8453", asset: "USDC", amount: "1000", payTo: "0xabc" }],
              }),
            ).toString("base64"),
          },
        });
      }
      return fetched({ status: 404, method: "GET" });
    };
    const { app, store } = await appWith(fetcher);
    const getCheck = await app.inject({ method: "POST", url: "/v1/vet", payload: { url: TARGET } });
    expect(getCheck.statusCode).toBe(200);
    expect(getCheck.json().payment_determination).toBe("could_not_determine");
    expect(getCheck.json().payment_determination_reason).toContain("could not determine");
    expect(getCheck.json().payment_determination_reason).not.toMatch(/no payment required/i);
    expect(getCheck.json().suggested_method).toBe("POST");
    expect(getCheck.json().risks.some((risk: { code: string }) => risk.code === "no_payment_challenge")).toBe(false);
    const postCheck = await app.inject({
      method: "POST",
      url: "/v1/vet",
      payload: { url: TARGET, method: "POST", json: { query: "example" } },
    });
    expect(postCheck.json().payment_determination).toBe("payment_requested");
    expect(postCheck.json().well_formed).toBe(true);
    await app.close();
    await store.close();
  });

  it("reports could not determine for 405 and includes the Allow header", () => {
    const report = inspectFetch(fetched({ status: 405, headers: { allow: "POST" }, method: "GET" }), "2026-12-30T00:00:00.000Z");
    expect(report.payment_determination).toBe("could_not_determine");
    expect(report.payment_determination_reason).toContain("Allow: POST");
    expect(report.suggested_method).toBe("POST");
  });

  it("says no payment requested only for the method that returned a free response", async () => {
    const { app, store } = await appWith(async () => fetched({ status: 200, method: "GET" }));
    const response = await app.inject({ method: "POST", url: "/v1/scan", payload: { url: TARGET } });
    expect(response.json().payment_determination).toBe("no_payment_requested");
    expect(response.json().payment_determination_reason).toContain("GET");
    expect(response.json().payment_determination_reason).toContain("only to the GET request");
    await app.close();
    await store.close();
  });

  it.each([400, 401, 403, 500])("reports could not determine for status %s", (status) => {
    const report = inspectFetch(fetched({ status, method: "GET" }), "2026-12-30T00:00:00.000Z");
    expect(report.payment_determination).toBe("could_not_determine");
    expect(report.well_formed).toBe(false);
  });

  it("rejects an oversized JSON body and caller credentials", () => {
    expect(() => normalizeProbe({ method: "POST", json: { note: "x".repeat(5000) } })).toThrow(SsrfError);
    expect(() => normalizeProbe({ method: "POST", json: { authorization: "Bearer secret" } })).toThrow(/credentials/i);
    expect(() => normalizeProbe({ method: "GET", json: { query: "no" } })).toThrow(/POST/);
  });

  it("does not fetch a private address", async () => {
    const fetcher = createSafeFetcher({ timeoutMs: 1000, maxBytes: 1024 });
    await expect(fetcher("http://127.0.0.1/paid", { method: "POST", json: { q: 1 } })).rejects.toBeInstanceOf(SsrfError);
  });

  it("serves a local POST-only mock only when the caller asks for POST", async () => {
    const server = createServer((request, response) => {
      if (request.method === "POST") {
        response.writeHead(402, {
          "payment-required": Buffer.from(
            JSON.stringify({
              x402Version: 2,
              accepts: [{ scheme: "exact", network: "base", asset: "USDC", amount: "1000", payTo: "0xabc" }],
            }),
          ).toString("base64"),
        });
        response.end("{}");
        return;
      }
      response.writeHead(404);
      response.end("missing");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const seen: string[] = [];
    const fetcher: ChallengeFetcher = async (_url, probe) => {
      const method = probe?.method ?? "GET";
      seen.push(method);
      const response = await fetch(`http://127.0.0.1:${port}/contents`, {
        method,
        headers: probe?.json ? { "content-type": "application/json" } : undefined,
        body: probe?.json ? JSON.stringify(probe.json) : undefined,
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key] = value;
      });
      return fetched({
        status: response.status,
        headers,
        body: await response.text(),
        method,
        tls: { used: false, certificate_valid: null, valid_to: null, valid_from: null, error: null },
      });
    };
    const { app, store } = await appWith(fetcher);
    const getCheck = await app.inject({ method: "POST", url: "/v1/drift", payload: { url: TARGET } });
    expect(getCheck.json().payment_determination).toBe("could_not_determine");
    expect(seen.every((method) => method === "GET")).toBe(true);
    expect(seen).not.toContain("POST");
    const postCheck = await app.inject({
      method: "POST",
      url: "/v1/scan",
      payload: { url: TARGET, method: "POST", json: { ids: ["a"] } },
    });
    expect(postCheck.json().http_status).toBe(402);
    expect(seen.at(-1)).toBe("POST");
    await app.close();
    await store.close();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });
});
