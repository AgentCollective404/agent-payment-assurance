CREATE TABLE IF NOT EXISTS traffic_daily (
  day TEXT NOT NULL,
  class TEXT NOT NULL,
  path_group TEXT NOT NULL,
  ua_token TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, class, path_group, ua_token)
);
