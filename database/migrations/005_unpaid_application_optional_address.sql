-- Migration 5: address fields optional on the Site Visit Entry Pass form ("Book Without Payment" feature)
-- Changes ONLY the feature's own table unpaid_booking_applications: state, city, pincode and address may now be NULL
-- (left blank by the customer). Same types and sizes as before; existing rows and values are unchanged.
-- No other table is touched (registrations, payments, Channel Partner tables are not affected).
-- One ALTER statement, so it is applied completely or not at all. Re-running it is harmless (MODIFY to the same definition).
-- Applied once at startup and recorded in schema_migrations (version 5). Works on MariaDB 10.4+ and MySQL 8.0+.
-- Rollback (manual, only if no application has a blank address field, otherwise it fails and changes nothing):
--   ALTER TABLE unpaid_booking_applications MODIFY state VARCHAR(80) NOT NULL, MODIFY city VARCHAR(80) NOT NULL,
--     MODIFY pincode VARCHAR(12) NOT NULL, MODIFY address TEXT NOT NULL;
--   DELETE FROM schema_migrations WHERE version = 5;

ALTER TABLE unpaid_booking_applications
  MODIFY state VARCHAR(80) NULL,
  MODIFY city VARCHAR(80) NULL,
  MODIFY pincode VARCHAR(12) NULL,
  MODIFY address TEXT NULL;
