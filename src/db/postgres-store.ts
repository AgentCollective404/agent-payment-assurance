import { and, asc, desc, eq, type SQL } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.pg.js";
import { POSTGRES_SCHEMA } from "./sql.js";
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

type PgDb = NodePgDatabase<typeof schema>;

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

function sqlStatements(sql: string): string[] {
  return sql
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export async function createPostgresStore(databaseUrl: string): Promise<Store> {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 5,
    connectionTimeoutMillis: 10_000,
  });
  pool.on("error", (error) => {
    console.warn(`Postgres client error: ${error.message}`);
  });
  try {
    for (const statement of sqlStatements(POSTGRES_SCHEMA)) {
      await pool.query(statement);
    }
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
  const db: PgDb = drizzle(pool, { schema });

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
      await db.insert(schema.runs).values({
        id: run.id,
        createdAt: run.createdAt,
        spendLimitMsat: run.spendLimitMsat,
        acceptedNetworks: JSON.stringify(run.acceptedNetworks),
        label: run.label,
        finishedAt: run.finishedAt,
      });
    },

    async getRun(id: string): Promise<RunRecord | null> {
      const rows = await db.select().from(schema.runs).where(eq(schema.runs.id, id)).limit(1);
      const row = rows[0];
      return row ? mapRun(row) : null;
    },

    async finishRun(id: string, finishedAt: string): Promise<void> {
      await db.update(schema.runs).set({ finishedAt }).where(eq(schema.runs.id, id));
    },

    async appendEvent(event: Omit<EventRecord, "id">): Promise<void> {
      await db.insert(schema.events).values({
        runId: event.runId,
        scenario: event.scenario,
        type: event.type,
        payload: JSON.stringify(event.payload),
        createdAt: event.createdAt,
      });
    },

    async listEvents(runId: string): Promise<EventRecord[]> {
      const rows = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.runId, runId))
        .orderBy(asc(schema.events.id));
      return rows.map(mapEvent);
    },

    async insertInvoice(invoice: NewInvoice): Promise<void> {
      await db.insert(schema.invoices).values({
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
      });
    },

    async getInvoice(paymentHash: string): Promise<InvoiceRecord | null> {
      const rows = await db
        .select()
        .from(schema.invoices)
        .where(eq(schema.invoices.paymentHash, paymentHash))
        .limit(1);
      const row = rows[0];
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
      const rows = await db
        .select()
        .from(schema.invoices)
        .where(and(...filters))
        .orderBy(desc(schema.invoices.createdAt))
        .limit(1);
      const row = rows[0];
      return row ? mapInvoice(row) : null;
    },

    async markSettled(paymentHash: string, settledAt: string, preimage?: string): Promise<void> {
      await db
        .update(schema.invoices)
        .set({ state: "settled", settledAt, ...(preimage ? { preimage } : {}) })
        .where(eq(schema.invoices.paymentHash, paymentHash));
    },

    async decrementUse(paymentHash: string): Promise<boolean> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const rows = await client.query<{ uses_remaining: number }>(
          "SELECT uses_remaining FROM invoices WHERE payment_hash = $1 FOR UPDATE",
          [paymentHash],
        );
        const row = rows.rows[0];
        if (!row || row.uses_remaining <= 0) {
          await client.query("ROLLBACK");
          return false;
        }
        await client.query("UPDATE invoices SET uses_remaining = uses_remaining - 1 WHERE payment_hash = $1", [paymentHash]);
        await client.query("COMMIT");
        return true;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },

    async saveReport(runId: string, body: string, createdAt: string): Promise<void> {
      await db.insert(schema.reports).values({ runId, body, createdAt }).onConflictDoNothing();
    },

    async recordExperiment(row: ExperimentRecord): Promise<void> {
      await db.insert(schema.experimentEvents).values({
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
      });
    },

    async listExperiments(): Promise<ExperimentRecord[]> {
      const rows = await db.select().from(schema.experimentEvents);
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
      const rows = await db.select().from(schema.reports).where(eq(schema.reports.runId, runId)).limit(1);
      return rows[0]?.body ?? null;
    },

    async recordTrafficDay(row: { day: string; trafficClass: string; pathGroup: string; uaToken: string }): Promise<void> {
      await pool.query(
        `INSERT INTO traffic_daily (day, class, path_group, ua_token, count) VALUES ($1, $2, $3, $4, 1)
         ON CONFLICT (day, class, path_group, ua_token) DO UPDATE SET count = traffic_daily.count + 1`,
        [row.day, row.trafficClass, row.pathGroup, row.uaToken],
      );
    },

    async listTrafficDays(): Promise<Array<{ day: string; trafficClass: string; pathGroup: string; uaToken: string; count: number }>> {
      const result = await pool.query<{ day: string; class: string; path_group: string; ua_token: string; count: number }>(
        "SELECT day, class, path_group, ua_token, count FROM traffic_daily",
      );
      return result.rows.map((row) => ({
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
      await pool.query(
        `INSERT INTO funnel_daily (day, bucket, metric, count, amount) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (day, bucket, metric) DO UPDATE SET count = funnel_daily.count + EXCLUDED.count, amount = funnel_daily.amount + EXCLUDED.amount`,
        [row.day, row.bucket, row.metric, row.count, row.amount],
      );
    },

    async listFunnelDays(): Promise<Array<{ day: string; bucket: string; metric: string; count: number; amount: number }>> {
      const result = await pool.query<{ day: string; bucket: string; metric: string; count: number; amount: number }>(
        "SELECT day, bucket, metric, count, amount FROM funnel_daily",
      );
      return result.rows;
    },

    async recordPayerDay(row: { day: string; payerId: string; bucket: string }): Promise<void> {
      await pool.query("INSERT INTO payer_days (day, payer_id, bucket) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [
        row.day,
        row.payerId,
        row.bucket,
      ]);
    },

    async listPayerDays(): Promise<Array<{ day: string; payerId: string; bucket: string }>> {
      const result = await pool.query<{ day: string; payer_id: string; bucket: string }>(
        "SELECT day, payer_id, bucket FROM payer_days",
      );
      return result.rows.map((row) => ({ day: row.day, payerId: row.payer_id, bucket: row.bucket }));
    },

    async getPaymentPause(): Promise<PaymentPause> {
      const result = await pool.query<{ paused: number; reason: string | null; tripped_at: string | null; cleared_at: string | null }>(
        "SELECT paused, reason, tripped_at, cleared_at FROM payment_pause WHERE id = 1",
      );
      const row = result.rows[0];
      if (!row) return { paused: false, reason: null, trippedAt: null, clearedAt: null };
      return { paused: Number(row.paused) === 1, reason: row.reason, trippedAt: row.tripped_at, clearedAt: row.cleared_at };
    },

    async tripPaymentPause(reason: string, trippedAt: string): Promise<void> {
      await pool.query(
        `INSERT INTO payment_pause (id, paused, reason, tripped_at, cleared_at) VALUES (1, 1, $1, $2, NULL)
         ON CONFLICT (id) DO UPDATE SET paused = 1, reason = EXCLUDED.reason, tripped_at = EXCLUDED.tripped_at, cleared_at = NULL`,
        [reason, trippedAt],
      );
    },

    async clearPaymentPause(clearedAt: string): Promise<void> {
      await pool.query(
        `INSERT INTO payment_pause (id, paused, reason, tripped_at, cleared_at) VALUES (1, 0, NULL, NULL, $1)
         ON CONFLICT (id) DO UPDATE SET paused = 0, reason = NULL, cleared_at = EXCLUDED.cleared_at`,
        [clearedAt],
      );
    },

    async getPendingSettlement(nonce: string): Promise<PendingSettlement | null> {
      const result = await pool.query<{
        nonce: string;
        transaction_hash: string | null;
        network: string;
        payload_json: string;
        requirements_json: string;
        request_hash: string;
        payer: string | null;
        created_at: string;
        delivered: number;
      }>("SELECT * FROM pending_settlements WHERE nonce = $1", [nonce]);
      const row = result.rows[0];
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
        delivered: Number(row.delivered) === 1,
      };
    },

    async savePendingSettlement(row: PendingSettlement): Promise<void> {
      await pool.query(
        `INSERT INTO pending_settlements
          (nonce, transaction_hash, network, payload_json, requirements_json, request_hash, payer, created_at, delivered)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (nonce) DO UPDATE SET
           transaction_hash = EXCLUDED.transaction_hash,
           payload_json = EXCLUDED.payload_json,
           requirements_json = EXCLUDED.requirements_json,
           delivered = EXCLUDED.delivered`,
        [
          row.nonce,
          row.transaction,
          row.network,
          row.payloadJson,
          row.requirementsJson,
          row.requestHash,
          row.payer,
          row.createdAt,
          row.delivered ? 1 : 0,
        ],
      );
    },

    async markPendingDelivered(nonce: string): Promise<void> {
      await pool.query("UPDATE pending_settlements SET delivered = 1 WHERE nonce = $1", [nonce]);
    },

    async getSettledPayment(nonce: string): Promise<SettledPayment | null> {
      const result = await pool.query<{
        nonce: string;
        payer: string | null;
        day: string;
        month: string;
        amount_atomic: string;
        transaction_hash: string | null;
        delivered: number;
        bucket: string;
        created_at: string;
      }>("SELECT * FROM settled_payments WHERE nonce = $1", [nonce]);
      const row = result.rows[0];
      if (!row) return null;
      return {
        nonce: row.nonce,
        payer: row.payer,
        day: row.day,
        month: row.month,
        amountAtomic: row.amount_atomic,
        transaction: row.transaction_hash,
        delivered: Number(row.delivered) === 1,
        bucket: row.bucket,
        createdAt: row.created_at,
      };
    },

    async recordSettledPayment(row: SettledPayment): Promise<"inserted" | "duplicate"> {
      const result = await pool.query(
        `INSERT INTO settled_payments
          (nonce, payer, day, month, amount_atomic, transaction_hash, delivered, bucket, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (nonce) DO NOTHING`,
        [
          row.nonce,
          row.payer,
          row.day,
          row.month,
          row.amountAtomic,
          row.transaction,
          row.delivered ? 1 : 0,
          row.bucket,
          row.createdAt,
        ],
      );
      return result.rowCount === 1 ? "inserted" : "duplicate";
    },

    async markSettledDelivered(nonce: string): Promise<void> {
      await pool.query("UPDATE settled_payments SET delivered = 1 WHERE nonce = $1", [nonce]);
    },

    async countSettledPayments(filter: { day?: string; month?: string; payer?: string }): Promise<number> {
      const clauses: string[] = [];
      const values: string[] = [];
      if (filter.day) {
        values.push(filter.day);
        clauses.push(`day = $${values.length}`);
      }
      if (filter.month) {
        values.push(filter.month);
        clauses.push(`month = $${values.length}`);
      }
      if (filter.payer) {
        values.push(filter.payer);
        clauses.push(`lower(payer) = lower($${values.length})`);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const result = await pool.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM settled_payments ${where}`, values);
      return Number(result.rows[0]?.count ?? 0);
    },

    async close(): Promise<void> {
      await pool.end();
    },
  };
}
