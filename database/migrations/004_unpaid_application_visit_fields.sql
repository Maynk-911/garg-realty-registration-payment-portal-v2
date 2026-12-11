-- Migration 4: two fields of the Site Visit Entry Pass form ("Book Without Payment" feature)
-- Adds two NULLable columns to the feature's own table only. No other table is touched; existing rows stay valid (NULL).
-- One ALTER statement, so it is applied completely or not at all. Applied once at startup, recorded in schema_migrations (version 4).
-- Rollback (manual): ALTER TABLE unpaid_booking_applications DROP COLUMN connected_employee_name, DROP COLUMN preferred_visit_date;
--                    DELETE FROM schema_migrations WHERE version = 4;
-- Works on MariaDB 10.4+ and MySQL 8.0+.

ALTER TABLE unpaid_booking_applications
  ADD COLUMN connected_employee_name VARCHAR(120) NULL AFTER notes,
  ADD COLUMN preferred_visit_date DATE NULL AFTER connected_employee_name;
