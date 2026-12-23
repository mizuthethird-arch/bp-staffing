CREATE TABLE rota_weeks (
  week DATE NOT NULL PRIMARY KEY,
  published_at DATETIME(3) NOT NULL
);

CREATE TABLE planned_shifts (
  id CHAR(36) NOT NULL PRIMARY KEY,
  week DATE NOT NULL,
  staff_id CHAR(36) NULL,
  role VARCHAR(40) NOT NULL,
  starts_at DATETIME(3) NOT NULL,
  ends_at DATETIME(3) NOT NULL,
  KEY idx_planned_shifts_staff (staff_id, ends_at),
  CONSTRAINT fk_planned_shifts_week FOREIGN KEY (week) REFERENCES rota_weeks (week)
);

CREATE TABLE rota_calendars (
  staff_id CHAR(36) NOT NULL PRIMARY KEY,
  token_hash BINARY(32) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  UNIQUE KEY uq_rota_calendars_token (token_hash)
);

CREATE TABLE tip_pools (
  id CHAR(36) NOT NULL PRIMARY KEY,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  total_cents INT UNSIGNED NOT NULL,
  rule VARCHAR(6) NOT NULL,
  closed_at DATETIME(3) NULL,
  closed_by CHAR(36) NULL,
  created_at DATETIME(3) NOT NULL,
  KEY idx_tip_pools_period (period_start)
);

-- One row for each day a pool covers, so two pools never share a day.
CREATE TABLE tip_pool_days (
  day DATE NOT NULL PRIMARY KEY,
  pool_id CHAR(36) NOT NULL,
  CONSTRAINT fk_tip_pool_days_pool FOREIGN KEY (pool_id) REFERENCES tip_pools (id)
);

CREATE TABLE tip_allocations (
  pool_id CHAR(36) NOT NULL,
  staff_id CHAR(36) NOT NULL,
  minutes INT UNSIGNED NOT NULL,
  amount_cents INT UNSIGNED NOT NULL,
  PRIMARY KEY (pool_id, staff_id),
  KEY idx_tip_allocations_staff (staff_id),
  CONSTRAINT fk_tip_allocations_pool FOREIGN KEY (pool_id) REFERENCES tip_pools (id)
);
