import { realPaymentsActive, type AppConfig } from "../config.js";
import { SCENARIOS } from "../simulator/scenarios.js";

export function renderLanding(config: AppConfig): string {
  const prices = config.prices;
  const real = realPaymentsActive(config);
  const usd = config.x402;
  const scenarios = SCENARIOS.map(
    (scenario) => `<li><strong>${escapeHtml(scenario.title)}</strong> — ${escapeHtml(scenario.fixture)}</li>`,
  ).join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Assurance</title>
<meta name="description" content="Check whether an API or tool result can be trusted before your agent acts on it. Free payment preflight, catalog drift checks, and a mock failure lab.">
<link rel="describedby" href="/llms.txt">
<link rel="alternate" type="text/plain" href="/llms.txt">
<link rel="alternate" type="text/markdown" href="/skill.md">
<link rel="icon" href="/icon.png" type="image/png">
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: #f3ecdf;
    color: #1c1915;
    font: 18px/1.5 "Iowan Old Style", Palatino, Georgia, serif;
  }
  main { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }
  header { display: flex; justify-content: space-between; gap: 1rem; align-items: baseline; border-bottom: 2px solid #1c1915; padding-bottom: 0.75rem; }
  .mark { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.78rem; letter-spacing: 0.08em; text-transform: uppercase; }
  .stamp { border: 2px solid #9a3412; color: #9a3412; padding: 0.15rem 0.45rem; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.72rem; letter-spacing: 0.06em; }
  h1 { font-size: clamp(2.2rem, 5vw, 3.4rem); line-height: 1.05; font-weight: 600; margin: 1.4rem 0 0.4rem; }
  .tag { font-size: 1.25rem; margin: 0 0 1.2rem; }
  p { margin: 0.8rem 0; }
  h2 { font-size: 1.35rem; margin: 2rem 0 0.6rem; }
  ol, ul { padding-left: 1.2rem; }
  li { margin: 0.35rem 0; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 0.45rem 0; border-bottom: 1px solid #cbbfa8; vertical-align: baseline; }
  a { color: #0f6e56; }
  .tip { margin-top: 2rem; padding-top: 1rem; border-top: 1px solid #cbbfa8; font-size: 0.95rem; }
  footer { margin-top: 2rem; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.78rem; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; }
</style>
</head>
<body>
<main>
  <header>
    <div class="mark">Agent Assurance</div>
    <div class="stamp">Version 4.1</div>
  </header>
  <h1>Check whether an API or tool result can be trusted before your agent acts on it.</h1>
  <p class="tag">Free local-style checks first. Payment preflight, catalog drift, and a failure lab sit under that trust check.</p>
  ${usd.testDeployment ? "<p><strong>Test deployment.</strong> Base Sepolia only. Test USDC, no real funds, and not the production service.</p>" : ""}
  <p>Agent Assurance helps developers decide whether a caller-supplied API or tool result is safe to use. It inspects HTTP 402 challenges, compares live prices with declared catalogs, and runs a controlled failure lab. ${real ? "The failure simulator still uses lnmock1 test invoices. Priced checks create BOLT11 invoices paid to the owner's receive-only wallet. This server cannot spend." : "No bitcoin moves. Real payments are off."}</p>
  <h2>Trust checks</h2>
  <ul>
    <li>Payment preflight at <code>POST /v1/vet</code> and MCP tool <code>scan_endpoint</code>. Free. You submit the URL. Private, loopback, and metadata addresses are refused. It does not pay.</li>
    <li>Catalog drift check at <code>POST /v1/drift</code> and MCP tool <code>check_catalog_drift</code>. Free. It compares a live HTTP 402, x402 (USDC), or L402 (Lightning) price with a declared <code>/.well-known/x402</code> manifest, a catalog URL, or an expected price. It does not pay.</li>
    <li>Payment-failure lab. Free. MCP tools <code>start_simulator_run</code> and <code>get_readiness_report</code> exercise ten controlled scenarios and return a signed readiness report. Test invoices use the <code>lnmock1</code> prefix and spend no real sats.</li>
  </ul>
  <h2>Ten failure scenarios</h2>
  <ol>${scenarios}</ol>
  <h2>Also on this server</h2>
  <ul>
    <li>Wallet readiness checklist and a self-report check. Free. It does not connect to a wallet.</li>
    <li>Endpoint quick scan. Free. You submit the URL. Private, loopback, and metadata addresses are refused.</li>
    <li>Automated daily drift monitoring for endpoint catalogs is listed as a USD monthly plan. No monitor is running in this build, and no real payment flow is enabled.</li>
  </ul>
  <h2>Experimental prices</h2>
  <p>${real ? "Prices are listed in USD first. Lightning amounts are secondary. Priced checks settle on the owner's receive-only NWC wallet. The failure simulator still uses lnmock1 test invoices." : "Prices are listed in USD first. Lightning amounts are secondary. Priced checks use lnmock1 test invoices and spend no real sats. Real payments are off."}</p>
  <table>
    <thead><tr><th>Check</th><th>USD</th><th>Sats</th></tr></thead>
    <tbody>
      <tr><td>Wallet Doctor, readiness check, failure simulator, preflight</td><td>$0</td><td>0</td></tr>
      <tr><td>Advanced verification</td><td>$${usd.verifyPriceUsd}</td><td>${prices.advancedSats} sats</td></tr>
      <tr><td>Live test</td><td>$0.021</td><td>${prices.liveTestSats} sats</td></tr>
      <tr><td>Deep diagnostics</td><td>$${usd.diagnosticsPriceUsd}</td><td>${prices.deepDiagnosticsSats} sats</td></tr>
      <tr><td>Signed regression report</td><td>$0.05</td><td>${prices.regressionSats} sats</td></tr>
      <tr><td>Monitoring experiment (not running)</td><td>—</td><td>${prices.monitoringSatsPerMonth} sats/month</td></tr>
    </tbody>
  </table>
  <p>Machine-readable docs: <a href="/llms.txt">llms.txt</a>, <a href="/skill.md">skill.md</a>, <a href="/openapi.json">OpenAPI</a>, <a href="/v1/signing-key">report signing key</a>, <a href="/status">status</a>. MCP is at <a href="/mcp"><code>/mcp</code></a>.</p>
  <p class="tip">Optional tip: a tip is not part of any check. ${real ? "Paying a priced check pays the owner's wallet for that check only." : "lnmock1 test invoices spend no real sats."} A tip would not change a report, a score, or access to any endpoint.</p>
  <footer>United In Nature Ventures LLC · ${real ? "priced checks use the owner's receive-only wallet" : "lnmock1 test invoices spend no real sats"} · no custody</footer>
</main>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
