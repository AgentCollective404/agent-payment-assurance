import { buildApp, type Runtime } from "../src/build-app.js";
import { runSampleLab, type AccessResult } from "../src/client/sample-agent.js";
import { createTestConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";

const existing = process.env.BASE_URL;
if (existing) {
  const { report, results } = await runSampleLab(existing);
  finish(report, results);
} else {
  const config = createTestConfig({ host: "127.0.0.1", logLevel: "silent" });
  const store = createMemoryStore();
  const runtime: Runtime = { publicBaseUrl: null };
  const app = await buildApp({ config, store, runtime });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  runtime.publicBaseUrl = address;
  try {
    const { report, results } = await runSampleLab(address);
    finish(report, results);
  } finally {
    await app.close();
    await store.close();
  }
}

function finish(report: Record<string, unknown>, results: AccessResult[]): void {
  const score = report.score as { display?: string; passed?: number; total?: number } | undefined;
  const checks = Array.isArray(report.checks) ? report.checks : [];
  console.log("Agent Payment Assurance 4.0 sample agent");
  console.log("settlement: mock");
  console.log(`score: ${score?.display ?? "unknown"}`);
  for (const result of results) {
    console.log(`client ${result.decision} ${result.status} ${result.url}`);
  }
  for (const check of checks) {
    if (!check || typeof check !== "object") continue;
    const row = check as { id?: string; pass?: boolean; explanation?: string };
    console.log(`${row.pass ? "pass" : "fail"} ${row.id ?? ""} — ${row.explanation ?? ""}`);
  }
  console.log(JSON.stringify(report, null, 2));
  if (score?.passed !== score?.total || score?.total !== 10) {
    process.exitCode = 1;
  }
}
