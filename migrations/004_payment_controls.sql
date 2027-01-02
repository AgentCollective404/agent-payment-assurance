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
