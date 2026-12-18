import { buildApp, type Runtime } from "../src/build-app.js";
import { createTestConfig, type AppConfig } from "../src/config.js";
import { createMemoryStore } from "../src/db/sqlite-store.js";
import type { Store } from "../src/db/types.js";
import type { FastifyInstance } from "fastify";

export async function testApp(overrides: Partial<AppConfig> = {}): Promise<{
  app: FastifyInstance;
  store: Store;
  config: AppConfig;
  runtime: Runtime;
  close: () => Promise<void>;
}> {
  const config = createTestConfig({ publicBaseUrl: "http://127.0.0.1:8787", ...overrides });
  const store = createMemoryStore();
  const runtime: Runtime = { publicBaseUrl: config.publicBaseUrl };
  const app = await buildApp({ config, store, runtime });
  return {
    app,
    store,
    config,
    runtime,
    close: async () => {
      await app.close();
      await store.close();
    },
  };
}
