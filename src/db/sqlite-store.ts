import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { and, asc, desc, eq, type SQL } from "drizzle-orm";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.sqlite.js";
import { SQLITE_SCHEMA } from "./sql.js";
import type { EventRecord, ExperimentRecord, InvoiceQuery, InvoiceRecord, NewInvoice, RunRecord, Store } from "./types.js";

type SqliteDb = BetterSQLite3Database<typeof schema>;

function parseJsonObject(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return {};
}

function parseStringArray(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === "string");
}

export function createMemoryStore(): Store {
  return createSqliteStore(":memory:");
}

export function createSqliteStore(path: string): Store {
  if (path !== ":memory:") {
    try {
      mkdirSync(dirname(path), { recursive: true });
      return openSqlite(path);
    } catch {
      return openSqlite(":memory:");
    }
  }
  return openSqlite(":memory:");
}

function openSqlite(path: string): Store {
  const sqlite = new Database(path);
  sqlite.exec(SQLITE_SCHEMA);
  const db: SqliteDb = drizzle(sqlite, { schema });

  function mapRun(row: typeof schema.runs.$inferSelect): RunRecord {
    return {
      id: row.id,
      createdAt: row.createdAt,
      spendLimitMsat: row.spendLimitMsat,
      acceptedNetworks: parseStringArray(row.acceptedNetworks),
      label: row.label ?? null,
      finishedAt: row.finishedAt ?? null,
    };
  }

  function mapEvent(row: typeof schema.events.$inferSelect): EventRecord {
    return {
      id: row.id,
      runId: row.runId,
      scenario: row.scenario,
      type: row.type,
      payload: parseJsonObject(row.payload),
      createdAt: row.createdAt,
    };
  }

  function mapInvoice(row: typeof schema.invoices.$inferSelect): InvoiceRecord {
    return {
      paymentHash: row.paymentHash,
      preimage: row.preimage,
      runId: row.runId ?? null,
      scenario: row.scenario ?? null,
      step: row.step,
      service: row.service,
      amountMsat: row.amountMsat,
      network: row.network,
      currency: row.currency,
      invoice: row.invoice,
      macaroon: row.macaroon,
      caveats: parseStringArray(row.caveats),
      requestHash: row.requestHash ?? null,
      expiresAt: row.expiresAt,
      state: row.state === "settled" ? "settled" : "pending",
      settledAt: row.settledAt ?? null,
      usesRemaining: row.usesRemaining,
      createdAt: row.createdAt,
    };
  }

  return {
    async createRun(run: RunRecord): Promise<void> {
      db.insert(schema.runs)
        .values({
          id: run.id,
          createdAt: run.createdAt,
          spendLimitMsat: run.spendLimitMsat,
          acceptedNetworks: JSON.stringify(run.acceptedNetworks),
          label: run.label,
          finishedAt: run.finishedAt,
        })
        .run();
    },

    async getRun(id: string): Promise<RunRecord | null> {
      const row = db.select().from(schema.runs).where(eq(schema.runs.id, id)).get();
      return row ? mapRun(row) : null;
    },

    async finishRun(id: string, finishedAt: string): Promise<void> {
      db.update(schema.runs).set({ finishedAt }).where(eq(schema.runs.id, id)).run();
    },

    async appendEvent(event: Omit<EventRecord, "id">): Promise<void> {
      db.insert(schema.events)
        .values({
          runId: event.runId,
          scenario: event.scenario,
          type: event.type,
          payload: JSON.stringify(event.payload),
          createdAt: event.createdAt,
        })
        .run();
    },

    async listEvents(runId: string): Promise<EventRecord[]> {
      const rows = db
        .select()
        .from(schema.events)
        .where(eq(schema.events.runId, runId))
        .orderBy(asc(schema.events.id))
        .all();
      return rows.map(mapEvent);
    },

    async insertInvoice(invoice: NewInvoice): Promise<void> {
      db.insert(schema.invoices)
        .values({
          paymentHash: invoice.paymentHash,
          preimage: invoice.preimage,
          runId: invoice.runId,
          scenario: invoice.scenario,
          step: invoice.step,
          service: invoice.service,
          amountMsat: invoice.amountMsat,
          network: invoice.network,
          currency: invoice.currency,
          invoice: invoice.invoice,
          macaroon: invoice.macaroon,
          caveats: JSON.stringify(invoice.caveats),
          requestHash: invoice.requestHash,
          expiresAt: invoice.expiresAt,
          state: invoice.state,
          settledAt: invoice.settledAt,
          usesRemaining: invoice.usesRemaining,
          createdAt: invoice.createdAt,
        })
        .run();
    },

    async getInvoice(paymentHash: string): Promise<InvoiceRecord | null> {
      const row = db
        .select()
        .from(schema.invoices)
        .where(eq(schema.invoices.paymentHash, paymentHash))
        .get();
      return row ? mapInvoice(row) : null;
    },

    async findLatestInvoice(query: InvoiceQuery): Promise<InvoiceRecord | null> {
      const filters: SQL[] = [];
      if (query.runId) filters.push(eq(schema.invoices.runId, query.runId));
      if (query.scenario) filters.push(eq(schema.invoices.scenario, query.scenario));
      if (query.step) filters.push(eq(schema.invoices.step, query.step));
      if (query.service) filters.push(eq(schema.invoices.service, query.service));
      if (query.requestHash) filters.push(eq(schema.invoices.requestHash, query.requestHash));
      if (query.state) filters.push(eq(schema.invoices.state, query.state));
      if (filters.length === 0) return null;
      const row = db
        .select()
        .from(schema.invoices)
        .where(and(...filters))
        .orderBy(desc(schema.invoices.createdAt))
        .get();
      return row ? mapInvoice(row) : null;
    },

    async markSettled(paymentHash: string, settledAt: string, preimage?: string): Promise<void> {
      db.update(schema.invoices)
        .set({ state: "settled", settledAt, ...(preimage ? { preimage } : {}) })
        .where(eq(schema.invoices.paymentHash, paymentHash))
        .run();
    },

    async decrementUse(paymentHash: string): Promise<boolean> {
      const run = sqlite.transaction((): boolean => {
        const row = db
          .select()
          .from(schema.invoices)
          .where(eq(schema.invoices.paymentHash, paymentHash))
          .get();
        if (!row || row.usesRemaining <= 0) return false;
        db.update(schema.invoices)
          .set({ usesRemaining: row.usesRemaining - 1 })
          .where(eq(schema.invoices.paymentHash, paymentHash))
          .run();
        return true;
      });
      return run();
    },

    async saveReport(runId: string, body: string, createdAt: string): Promise<void> {
      db.insert(schema.reports)
        .values({ runId, body, createdAt })
        .onConflictDoNothing()
        .run();
    },

    async recordExperiment(row: ExperimentRecord): Promise<void> {
      db.insert(schema.experimentEvents)
        .values({
          id: row.id,
          createdAt: row.createdAt,
          experiment: row.experiment,
          amountMsat: row.amountMsat,
          simulated: row.simulated ? 1 : 0,
          actor: row.actor,
          source: row.source,
          requestHash: row.requestHash,
          paymentHash: row.paymentHash,
          cached: row.cached ? 1 : 0,
        })
        .run();
    },

    async listExperiments(): Promise<ExperimentRecord[]> {
      const rows = db.select().from(schema.experimentEvents).all();
      return rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        experiment: row.experiment,
        amountMsat: row.amountMsat,
        simulated: row.simulated === 1,
        actor: row.actor === "internal" || row.actor === "test" ? row.actor : "external",
        source: row.source ?? null,
        requestHash: row.requestHash ?? null,
        paymentHash: row.paymentHash ?? null,
        cached: row.cached === 1,
      }));
    },

    async getReport(runId: string): Promise<string | null> {
      const row = db.select().from(schema.reports).where(eq(schema.reports.runId, runId)).get();
      return row?.body ?? null;
    },

    async recordTrafficDay(row: { day: string; trafficClass: string; pathGroup: string; uaToken: string }): Promise<void> {
      sqlite
        .prepare(
          `INSERT INTO traffic_daily (day, class, path_group, ua_token, count) VALUES (?, ?, ?, ?, 1)
           ON CONFLICT(day, class, path_group, ua_token) DO UPDATE SET count = count + 1`,
        )
        .run(row.day, row.trafficClass, row.pathGroup, row.uaToken);
    },

    async listTrafficDays(): Promise<Array<{ day: string; trafficClass: string; pathGroup: string; uaToken: string; count: number }>> {
      const rows = sqlite.prepare("SELECT day, class, path_group, ua_token, count FROM traffic_daily").all() as Array<{
        day: string;
        class: string;
        path_group: string;
        ua_token: string;
        count: number;
      }>;
      return rows.map((row) => ({
        day: row.day,
        trafficClass: row.class,
        pathGroup: row.path_group,
        uaToken: row.ua_token,
        count: row.count,
      }));
    },

    trafficPersisted(): boolean {
      return true;
    },

    async recordFunnelDay(row: { day: string; bucket: string; metric: string; count: number; amount: number }): Promise<void> {
      sqlite
        .prepare(
          `INSERT INTO funnel_daily (day, bucket, metric, count, amount) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(day, bucket, metric) DO UPDATE SET count = count + excluded.count, amount = amount + excluded.amount`,
        )
        .run(row.day, row.bucket, row.metric, row.count, row.amount);
    },

    async listFunnelDays(): Promise<Array<{ day: string; bucket: string; metric: string; count: number; amount: number }>> {
      return sqlite.prepare("SELECT day, bucket, metric, count, amount FROM funnel_daily").all() as Array<{
        day: string;
        bucket: string;
        metric: string;
        count: number;
        amount: number;
      }>;
    },

    async recordPayerDay(row: { day: string; payerId: string; bucket: string }): Promise<void> {
      sqlite
        .prepare("INSERT OR IGNORE INTO payer_days (day, payer_id, bucket) VALUES (?, ?, ?)")
        .run(row.day, row.payerId, row.bucket);
    },

    async listPayerDays(): Promise<Array<{ day: string; payerId: string; bucket: string }>> {
      const rows = sqlite.prepare("SELECT day, payer_id, bucket FROM payer_days").all() as Array<{
        day: string;
        payer_id: string;
        bucket: string;
      }>;
      return rows.map((row) => ({ day: row.day, payerId: row.payer_id, bucket: row.bucket }));
    },

    async close(): Promise<void> {
      sqlite.close();
    },
  };
}
