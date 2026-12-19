import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

describe("postgres boot", () => {
  it("keeps listening when DATABASE_URL is refused", async () => {
    const port = await freePort();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      PAYMENT_PROVIDER: "mock",
      REAL_PAYMENTS_ENABLED: "false",
      DATABASE_URL: "postgres://127.0.0.1:1/tavern",
    };
    delete env.NWC_CONNECTION_URI;
    delete env.PUBLIC_BASE_URL;
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    try {
      const body = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`server did not answer\n${output}`)), 8_000);
        const poll = (): void => {
          fetch(`http://127.0.0.1:${port}/status`)
            .then(async (response) => {
              clearTimeout(timer);
              resolve(await response.text());
            })
            .catch(() => {
              if (child.exitCode !== null) {
                clearTimeout(timer);
                reject(new Error(`server exited ${child.exitCode}\n${output}`));
                return;
              }
              setTimeout(poll, 100);
            });
        };
        poll();
      });
      const status = JSON.parse(body) as { docs_base: string; payments: { real_funds: boolean; configured_provider: string } };
      expect(status.docs_base).toBe("https://agent-payment-assurance.apps.grok.bot");
      expect(status.payments.real_funds).toBe(false);
      expect(status.payments.configured_provider).toBe("mock");
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill("SIGTERM");
    }
  }, 12_000);
});
