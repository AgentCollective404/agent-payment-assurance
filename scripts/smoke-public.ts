import { smokePublic } from "../src/smoke.js";

const base = process.env.BASE_URL;
if (!base) {
  console.error("Set BASE_URL to the server origin. This script does not start a server and does not spend.");
  process.exit(1);
}
const result = await smokePublic(base);
for (const check of result.checks) {
  console.log(`${check.ok ? "pass" : "fail"} ${check.name} ${check.detail}`);
}
if (!result.ok) process.exit(1);
