import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { and, asc, desc, eq, type SQL } from "drizzle-orm";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.sqlite.js";
import { SQLITE_SCHEMA } from "./sql.js";
import type {
  EventRecord,
  ExperimentRecord,
  InvoiceQuery,
  InvoiceRecord,
  NewInvoice,
  PaymentPause,
  PendingSettlement,
  RunRecord,
  SettledPayment,
  Store,
} from "./types.js";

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

    async getPaymentPause(): Promise<PaymentPause> {
      const row = sqlite.prepare("SELECT paused, reason, tripped_at, cleared_at FROM payment_pause WHERE id = 1").get() as
        | { paused: number; reason: string | null; tripped_at: string | null; cleared_at: string | null }
        | undefined;
      if (!row) return { paused: false, reason: null, trippedAt: null, clearedAt: null };
      return {
        paused: row.paused === 1,
        reason: row.reason,
        trippedAt: row.tripped_at,
        clearedAt: row.cleared_at,
      };
    },

    async tripPaymentPause(reason: string, trippedAt: string): Promise<void> {
      sqlite
        .prepare(
          `INSERT INTO payment_pause (id, paused, reason, tripped_at, cleared_at) VALUES (1, 1, ?, ?, NULL)
           ON CONFLICT(id) DO UPDATE SET paused = 1, reason = excluded.reason, tripped_at = excluded.tripped_at, cleared_at = NULL`,
        )
        .run(reason, trippedAt);
    },

    async clearPaymentPause(clearedAt: string): Promise<void> {
      sqlite
        .prepare(
          `INSERT INTO payment_pause (id, paused, reason, tripped_at, cleared_at) VALUES (1, 0, NULL, NULL, ?)
           ON CONFLICT(id) DO UPDATE SET paused = 0, reason = NULL, cleared_at = excluded.cleared_at`,
        )
        .run(clearedAt);
    },

    async getPendingSettlement(nonce: string): Promise<PendingSettlement | null> {
      const row = sqlite.prepare("SELECT * FROM pending_settlements WHERE nonce = ?").get(nonce) as
        | {
            nonce: string;
            transaction_hash: string | null;
            network: string;
            payload_json: string;
            requirements_json: string;
            request_hash: string;
            payer: string | null;
            created_at: string;
            delivered: number;
          }
        | undefined;
      if (!row) return null;
      return {
        nonce: row.nonce,
        transaction: row.transaction_hash,
        network: row.network,
        payloadJson: row.payload_json,
        requirementsJson: row.requirements_json,
        requestHash: row.request_hash,
        payer: row.payer,
        createdAt: row.created_at,
        delivered: row.delivered === 1,
      };
    },

    async savePendingSettlement(row: PendingSettlement): Promise<void> {
      sqlite
        .prepare(
          `INSERT INTO pending_settlements
            (nonce, transaction_hash, network, payload_json, requirements_json, request_hash, payer, created_at, delivered)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(nonce) DO UPDATE SET
             transaction_hash = excluded.transaction_hash,
             payload_json = excluded.payload_json,
             requirements_json = excluded.requirements_json,
             delivered = excluded.delivered`,
        )
        .run(
          row.nonce,
          row.transaction,
          row.network,
          row.payloadJson,
          row.requirementsJson,
          row.requestHash,
          row.payer,
          row.createdAt,
          row.delivered ? 1 : 0,
        );
    },

    async markPendingDelivered(nonce: string): Promise<void> {
      sqlite.prepare("UPDATE pending_settlements SET delivered = 1 WHERE nonce = ?").run(nonce);
    },

    async getSettledPayment(nonce: string): Promise<SettledPayment | null> {
      const row = sqlite.prepare("SELECT * FROM settled_payments WHERE nonce = ?").get(nonce) as
        | {
            nonce: string;
            payer: string | null;
            day: string;
            month: string;
            amount_atomic: string;
            transaction_hash: string | null;
            delivered: number;
            bucket: string;
            created_at: string;
          }
        | undefined;
      if (!row) return null;
      return {
        nonce: row.nonce,
        payer: row.payer,
        day: row.day,
        month: row.month,
        amountAtomic: row.amount_atomic,
        transaction: row.transaction_hash,
        delivered: row.delivered === 1,
        bucket: row.bucket,
        createdAt: row.created_at,
      };
    },

    async recordSettledPayment(row: SettledPayment): Promise<"inserted" | "duplicate"> {
      const result = sqlite
        .prepare(
          `INSERT OR IGNORE INTO settled_payments
            (nonce, payer, day, month, amount_atomic, transaction_hash, delivered, bucket, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.nonce,
          row.payer,
          row.day,
          row.month,
          row.amountAtomic,
          row.transaction,
          row.delivered ? 1 : 0,
          row.bucket,
          row.createdAt,
        );
      return result.changes === 1 ? "inserted" : "duplicate";
    },

    async markSettledDelivered(nonce: string): Promise<void> {
      sqlite.prepare("UPDATE settled_payments SET delivered = 1 WHERE nonce = ?").run(nonce);
    },

    async countSettledPayments(filter: { day?: string; month?: string; payer?: string }): Promise<number> {
      const clauses: string[] = [];
      const values: string[] = [];
      if (filter.day) {
        clauses.push("day = ?");
        values.push(filter.day);
      }
      if (filter.month) {
        clauses.push("month = ?");
        values.push(filter.month);
      }
      if (filter.payer) {
        clauses.push("lower(payer) = lower(?)");
        values.push(filter.payer);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const row = sqlite.prepare(`SELECT COUNT(*) AS count FROM settled_payments ${where}`).get(...values) as { count: number };
      return row.count;
    },

    async close(): Promise<void> {
      sqlite.close();
    },
  };
}
