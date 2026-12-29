CREATE TABLE IF NOT EXISTS funnel_daily (
  day TEXT NOT NULL,
  bucket TEXT NOT NULL,
  metric TEXT NOT NULL,
  count INTEGER NOT NULL,
  amount DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (day, bucket, metric)
);
CREATE TABLE IF NOT EXISTS payer_days (
  day TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  PRIMARY KEY (day, payer_id, bucket)
);
