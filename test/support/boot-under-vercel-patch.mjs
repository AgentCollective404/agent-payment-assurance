import "./vercel-listen-patch.mjs";

await import("../../src/app.ts");
console.log("MODULE_EVALUATED");

const server = globalThis.__vercelCapturedServer;
if (!server) {
  console.error("NO_SERVER");
  process.exit(1);
}

await new Promise((resolve, reject) => {
  server.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
});
const address = server.address();
const port = typeof address === "object" && address ? address.port : 0;
const response = await fetch(`http://127.0.0.1:${port}/status`);
const body = await response.text();
if (response.status !== 200 || !body.includes("agent-payment-assurance") || !body.includes('"configured_provider":"mock"')) {
  console.error("BAD_STATUS", response.status, body.slice(0, 200));
  process.exit(1);
}
console.log("STATUS_OK");
process.exit(0);
