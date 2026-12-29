import { and, asc, desc, eq, type SQL } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.pg.js";
import { POSTGRES_SCHEMA } from "./sql.js";
import type { EventRecord, ExperimentRecord, InvoiceQuery, InvoiceRecord, NewInvoice, RunRecord, Store } from "./types.js";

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

    async close(): Promise<void> {
      await pool.end();
    },
  };
}
