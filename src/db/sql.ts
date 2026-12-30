export const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  spend_limit_msat INTEGER NOT NULL,
  accepted_networks TEXT NOT NULL,
  label TEXT,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  scenario TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_run_idx ON events(run_id, id);
CREATE TABLE IF NOT EXISTS invoices (
  payment_hash TEXT PRIMARY KEY,
  preimage TEXT NOT NULL,
  run_id TEXT,
  scenario TEXT,
  step TEXT NOT NULL,
  service TEXT NOT NULL,
  amount_msat INTEGER NOT NULL,
  network TEXT NOT NULL,
  currency TEXT NOT NULL,
  invoice TEXT NOT NULL,
  macaroon TEXT NOT NULL,
  caveats TEXT NOT NULL,
  request_hash TEXT,
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL,
  settled_at TEXT,
  uses_remaining INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  run_id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS experiment_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  experiment TEXT NOT NULL,
  amount_msat INTEGER NOT NULL,
  simulated INTEGER NOT NULL,
  actor TEXT NOT NULL,
  source TEXT,
  request_hash TEXT,
  payment_hash TEXT,
  cached INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS traffic_daily (
  day TEXT NOT NULL,
  class TEXT NOT NULL,
  path_group TEXT NOT NULL,
  ua_token TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, class, path_group, ua_token)
);
CREATE TABLE IF NOT EXISTS funnel_daily (
  day TEXT NOT NULL,
  bucket TEXT NOT NULL,
  metric TEXT NOT NULL,
  count INTEGER NOT NULL,
  amount REAL NOT NULL,
  PRIMARY KEY (day, bucket, metric)
);
CREATE TABLE IF NOT EXISTS payer_days (
  day TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  PRIMARY KEY (day, payer_id, bucket)
);
CREATE TABLE IF NOT EXISTS payment_pause (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  paused INTEGER NOT NULL,
  reason TEXT,
  tripped_at TEXT,
  cleared_at TEXT
);
CREATE TABLE IF NOT EXISTS pending_settlements (
  nonce TEXT PRIMARY KEY,
  transaction_hash TEXT,
  network TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  requirements_json TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  payer TEXT,
  created_at TEXT NOT NULL,
  delivered INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settled_payments (
  nonce TEXT PRIMARY KEY,
  payer TEXT,
  day TEXT NOT NULL,
  month TEXT NOT NULL,
  amount_atomic TEXT NOT NULL,
  transaction_hash TEXT,
  delivered INTEGER NOT NULL,
  bucket TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

export const POSTGRES_SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  spend_limit_msat INTEGER NOT NULL,
  accepted_networks TEXT NOT NULL,
  label TEXT,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id TEXT NOT NULL,
  scenario TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_run_idx ON events(run_id, id);
CREATE TABLE IF NOT EXISTS invoices (
  payment_hash TEXT PRIMARY KEY,
  preimage TEXT NOT NULL,
  run_id TEXT,
  scenario TEXT,
  step TEXT NOT NULL,
  service TEXT NOT NULL,
  amount_msat INTEGER NOT NULL,
  network TEXT NOT NULL,
  currency TEXT NOT NULL,
  invoice TEXT NOT NULL,
  macaroon TEXT NOT NULL,
  caveats TEXT NOT NULL,
  request_hash TEXT,
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL,
  settled_at TEXT,
  uses_remaining INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  run_id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS experiment_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  experiment TEXT NOT NULL,
  amount_msat INTEGER NOT NULL,
  simulated INTEGER NOT NULL,
  actor TEXT NOT NULL,
  source TEXT,
  request_hash TEXT,
  payment_hash TEXT,
  cached INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS traffic_daily (
  day TEXT NOT NULL,
  class TEXT NOT NULL,
  path_group TEXT NOT NULL,
  ua_token TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, class, path_group, ua_token)
);
CREATE TABLE IF NOT EXISTS funnel_daily (
  day TEXT NOT NULL,
  bucket TEXT NOT NULL,
  metric TEXT NOT NULL,
  count INTEGER NOT NULL,
  amount REAL NOT NULL,
  PRIMARY KEY (day, bucket, metric)
);
CREATE TABLE IF NOT EXISTS payer_days (
  day TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  PRIMARY KEY (day, payer_id, bucket)
);
CREATE TABLE IF NOT EXISTS payment_pause (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  paused INTEGER NOT NULL,
  reason TEXT,
  tripped_at TEXT,
  cleared_at TEXT
);
CREATE TABLE IF NOT EXISTS pending_settlements (
  nonce TEXT PRIMARY KEY,
  transaction_hash TEXT,
  network TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  requirements_json TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  payer TEXT,
  created_at TEXT NOT NULL,
  delivered INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settled_payments (
  nonce TEXT PRIMARY KEY,
  payer TEXT,
  day TEXT NOT NULL,
  month TEXT NOT NULL,
  amount_atomic TEXT NOT NULL,
  transaction_hash TEXT,
  delivered INTEGER NOT NULL,
  bucket TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;
