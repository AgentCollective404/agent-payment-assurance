import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const runs = sqliteTable("runs", {
  id: text("id").primaryKey(),
  createdAt: text("created_at").notNull(),
  spendLimitMsat: integer("spend_limit_msat").notNull(),
  acceptedNetworks: text("accepted_networks").notNull(),
  label: text("label"),
  finishedAt: text("finished_at"),
});

export const events = sqliteTable("events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  runId: text("run_id").notNull(),
  scenario: text("scenario").notNull(),
  type: text("type").notNull(),
  payload: text("payload").notNull(),
  createdAt: text("created_at").notNull(),
});

export const invoices = sqliteTable("invoices", {
  paymentHash: text("payment_hash").primaryKey(),
  preimage: text("preimage").notNull(),
  runId: text("run_id"),
  scenario: text("scenario"),
  step: text("step").notNull(),
  service: text("service").notNull(),
  amountMsat: integer("amount_msat").notNull(),
  network: text("network").notNull(),
  currency: text("currency").notNull(),
  invoice: text("invoice").notNull(),
  macaroon: text("macaroon").notNull(),
  caveats: text("caveats").notNull(),
  requestHash: text("request_hash"),
  expiresAt: text("expires_at").notNull(),
  state: text("state").notNull(),
  settledAt: text("settled_at"),
  usesRemaining: integer("uses_remaining").notNull(),
  createdAt: text("created_at").notNull(),
});

export const reports = sqliteTable("reports", {
  runId: text("run_id").primaryKey(),
  body: text("body").notNull(),
  createdAt: text("created_at").notNull(),
});

export const experimentEvents = sqliteTable("experiment_events", {
  id: text("id").primaryKey(),
  createdAt: text("created_at").notNull(),
  experiment: text("experiment").notNull(),
  amountMsat: integer("amount_msat").notNull(),
  simulated: integer("simulated").notNull(),
  actor: text("actor").notNull(),
  source: text("source"),
  requestHash: text("request_hash"),
  paymentHash: text("payment_hash"),
  cached: integer("cached").notNull(),
});
