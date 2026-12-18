import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("hosted listen patch", () => {
  it("finishes loading when the runtime swallows http.Server.listen", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", "test/support/boot-under-vercel-patch.mjs"], {
      env: (() => {
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          NODE_ENV: "production",
          HOST: "127.0.0.1",
          PORT: "0",
          PAYMENT_PROVIDER: "mock",
          REAL_PAYMENTS_ENABLED: "false",
        };
        delete env.DATABASE_URL;
        delete env.NWC_CONNECTION_URI;
        delete env.PUBLIC_BASE_URL;
        return env;
      })(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    const code = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error(`module evaluation did not finish\n${output}`));
      }, 8_000);
      child.on("exit", (exitCode) => {
        clearTimeout(timer);
        resolve(exitCode ?? 1);
      });
    });
    expect(output, output).toContain("MODULE_EVALUATED");
    expect(output, output).toContain("STATUS_OK");
    expect(code).toBe(0);
  }, 12_000);
});