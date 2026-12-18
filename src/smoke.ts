import { runSampleLab } from "./client/sample-agent.js";

export type SmokeResult = { ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> };

export async function smokePublic(baseUrl: string, fetchImpl: typeof fetch = fetch): Promise<SmokeResult> {
  const checks: SmokeResult["checks"] = [];
  const base = baseUrl.replace(/\/$/, "");
  async function hit(name: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
      checks.push({ name, ok: true, detail: "ok" });
    } catch (error) {
      checks.push({ name, ok: false, detail: error instanceof Error ? error.message : "failed" });
    }
  }
  await hit("home", async () => {
    const response = await fetchImpl(`${base}/`);
    if (response.status !== 200) throw new Error(String(response.status));
  });
  await hit("llms", async () => {
    const response = await fetchImpl(`${base}/llms.txt`);
    const text = await response.text();
    if (response.status !== 200) throw new Error(String(response.status));
    assertNoLocalhost(text);
  });
  await hit("openapi", async () => {
    const response = await fetchImpl(`${base}/openapi.json`);
    const text = await response.text();
    if (response.status !== 200 || !text.includes('"openapi": "3.1.0"') && !text.includes('"openapi":"3.1.0"')) {
      if (!text.includes("3.1.0")) throw new Error("missing 3.1.0");
    }
    assertNoLocalhost(text);
  });
  for (const path of ["/status", "/health", "/v1/signing-key", "/.well-known/jwks.json", "/v1/wallet/readiness", "/v1/lab/scenarios", "/v1/experiments", "/v1/monitoring", "/robots.txt"]) {
    await hit(`GET ${path}`, async () => {
      const response = await fetchImpl(`${base}${path}`);
      if (response.status !== 200) throw new Error(String(response.status));
    });
  }
  await hit("wallet check", async () => {
    const response = await fetchImpl(`${base}/v1/wallet/check`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    if (response.status !== 200) throw new Error(String(response.status));
  });
  await hit("ssrf scan", async () => {
    const response = await fetchImpl(`${base}/v1/scan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://127.0.0.1/" }),
    });
    if (response.status !== 400) throw new Error(String(response.status));
  });
  await hit("free preflight blocks private urls", async () => {
    const response = await fetchImpl(`${base}/v1/vet`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://169.254.169.254/" }),
    });
    if (response.status !== 400) throw new Error(String(response.status));
  });
  await hit("advanced price", async () => {
    const response = await fetchImpl(`${base}/v1/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/paid" }),
    });
    const body = (await response.json()) as { l402?: { amount_msat?: string } };
    if (response.status !== 402 || body.l402?.amount_msat !== "10000") throw new Error(String(response.status));
  });
  await hit("live test price", async () => {
    const response = await fetchImpl(`${base}/v1/live-test`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const body = (await response.json()) as { l402?: { amount_msat?: string }; simulated?: boolean };
    if (response.status !== 402 || body.l402?.amount_msat !== "21000" || body.simulated !== true) throw new Error("live test challenge");
  });
  await hit("diagnostics price", async () => {
    const response = await fetchImpl(`${base}/v1/diagnostics`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/paid" }),
    });
    const body = (await response.json()) as { l402?: { amount_msat?: string } };
    if (response.status !== 402 || body.l402?.amount_msat !== "250000") throw new Error("diagnostics challenge");
  });
  await hit("contributions refused", async () => {
    const response = await fetchImpl(`${base}/v1/contributions`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const body = (await response.json()) as { accepted?: boolean };
    if (body.accepted !== false) throw new Error("contribution accepted");
  });
  await hit("ten scenarios", async () => {
    const { report } = await runSampleLab(base, undefined, fetchImpl);
    const score = report.score as { passed?: number; total?: number };
    if (score.passed !== 10 || score.total !== 10) throw new Error(JSON.stringify(score));
    const verified = await fetchImpl(`${base}/v1/reports/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(report),
    });
    const verdict = (await verified.json()) as { valid?: boolean };
    if (verdict.valid !== true) throw new Error("report signature");
  });
  return { ok: checks.every((check) => check.ok), checks };
}

function assertNoLocalhost(text: string): void {
  if (text.includes("127.0.0.1") || text.includes("localhost")) {
    throw new Error("public doc contains a localhost address");
  }
}
