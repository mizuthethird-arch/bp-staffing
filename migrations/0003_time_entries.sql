CREATE TABLE time_entries (
  id CHAR(36) NOT NULL PRIMARY KEY,
  staff_id CHAR(36) NOT NULL,
  clock_in_at DATETIME(3) NOT NULL,
  clock_out_at DATETIME(3) NULL,
  device_id CHAR(36) NULL,
  method VARCHAR(6) NOT NULL,
  edited_by CHAR(36) NULL,
  edit_reason TEXT NULL,
  corrects_id CHAR(36) NULL,
  superseded_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  open_staff_id CHAR(36) GENERATED ALWAYS AS (CASE WHEN clock_out_at IS NULL AND superseded_at IS NULL THEN staff_id END) STORED,
  UNIQUE KEY uq_time_entries_open (open_staff_id),
  KEY idx_time_entries_clock_in (clock_in_at),
  KEY idx_time_entries_staff (staff_id, clock_in_at)
);
