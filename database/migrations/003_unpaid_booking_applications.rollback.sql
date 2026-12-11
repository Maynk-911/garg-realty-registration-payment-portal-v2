-- MANUAL rollback of migration 3 ("Book Without Payment"). Never run automatically.
-- Run only if the feature is being removed permanently, AFTER exporting these two tables (phpMyAdmin > Export),
-- because this deletes every unpaid application and every admin-approved unpaid booking.
-- It does not touch registrations, payments, projects or any Channel Partner table.
-- First deploy a version without the feature (migration 3 removed from MIGRATIONS in src/server/mysqlStore.ts);
-- otherwise the next start applies migration 3 again and re-creates the (empty) tables.

DROP TABLE IF EXISTS unpaid_bookings;
DROP TABLE IF EXISTS unpaid_booking_applications;
DELETE FROM counters WHERE name IN ('unpaid_application_seq', 'unpaid_booking_seq');
DELETE FROM schema_migrations WHERE version = 3;
