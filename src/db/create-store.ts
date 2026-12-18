import type { AppConfig } from "../config.js";
import { createJsMemoryStore } from "./memory-store.js";
import type { Store } from "./types.js";

export async function createStore(config: AppConfig, open?: () => Promise<Store>): Promise<Store> {
  try {
    if (open) return await open();
    if (config.databaseUrl && /^postgres(ql)?:\/\//i.test(config.databaseUrl)) {
      const { createPostgresStore } = await import("./postgres-store.js");
      return await createPostgresStore(config.databaseUrl);
    }
    const modulePath = "./sqlite-store.js";
    const loaded = (await import(modulePath)) as typeof import("./sqlite-store.js");
    return loaded.createSqliteStore(config.sqlitePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : "store unavailable";
    console.warn(`Payment store fell back to process memory: ${message}`);
    return createJsMemoryStore();
  }
}
