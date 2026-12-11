-- Migration 3: "Book Without Payment" applications and admin-approved unpaid bookings (temporary feature)
-- Adds NEW tables only. It never alters, empties or drops registrations, payments or any Channel Partner table.
-- Applied once by the server at startup and recorded in schema_migrations (version 3).
-- Every statement is idempotent (IF NOT EXISTS / INSERT IGNORE), so re-running it after an interrupted start is safe.
-- Rollback (manual, only if the feature is withdrawn): 003_unpaid_booking_applications.rollback.sql
-- Works on MariaDB 10.4+ and MySQL 8.0+. Timestamps are UTC.

-- Applications submitted from /book-without-payment
CREATE TABLE IF NOT EXISTS unpaid_booking_applications (
  id VARCHAR(40) NOT NULL PRIMARY KEY,
  application_ref VARCHAR(40) NOT NULL,
  status VARCHAR(24) NOT NULL,
  client_submission_id VARCHAR(64) NULL,
  project_id VARCHAR(64) NOT NULL,
  project_name VARCHAR(80) NOT NULL,
  selected_plan VARCHAR(120) NOT NULL,
  units_count INT NOT NULL DEFAULT 1,
  token_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  total_price DECIMAL(14,2) NOT NULL DEFAULT 0,
  full_name VARCHAR(160) NOT NULL,
  mobile VARCHAR(20) NOT NULL,
  whatsapp VARCHAR(20) NULL,
  email VARCHAR(190) NOT NULL,
  date_of_birth VARCHAR(20) NULL,
  country VARCHAR(80) NOT NULL,
  state VARCHAR(80) NOT NULL,
  city VARCHAR(80) NOT NULL,
  pincode VARCHAR(12) NOT NULL,
  address TEXT NOT NULL,
  requirement VARCHAR(255) NULL,
  notes TEXT NULL,
  consent_at DATETIME(3) NOT NULL,
  terms_version VARCHAR(20) NOT NULL,
  ip_address VARCHAR(64) NULL,
  user_agent VARCHAR(512) NULL,
  decision_reason TEXT NULL,
  reviewed_by VARCHAR(190) NULL,
  reviewed_at DATETIME(3) NULL,
  booking_id VARCHAR(40) NULL,
  booking_number VARCHAR(40) NULL,
  decision_email_status VARCHAR(20) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  UNIQUE KEY uq_unpaid_applications_ref (application_ref),
  UNIQUE KEY uq_unpaid_applications_submission (client_submission_id),
  KEY idx_unpaid_applications_status_created (status, created_at),
  KEY idx_unpaid_applications_created (created_at),
  KEY idx_unpaid_applications_project (project_id),
  KEY idx_unpaid_applications_mobile (mobile),
  KEY idx_unpaid_applications_email (email),
  CONSTRAINT fk_unpaid_applications_project FOREIGN KEY (project_id) REFERENCES projects (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_unpaid_applications_status CHECK (status IN ('PENDING_APPROVAL','APPROVED','REJECTED')),
  CONSTRAINT chk_unpaid_applications_numbers CHECK (units_count >= 1 AND token_amount >= 0 AND total_price >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Bookings created when an admin approves an application. Payment status is always UNPAID.
-- UNIQUE(application_id): one application can never produce two bookings, even if Approve is clicked twice.
CREATE TABLE IF NOT EXISTS unpaid_bookings (
  id VARCHAR(40) NOT NULL PRIMARY KEY,
  booking_number VARCHAR(40) NOT NULL,
  application_id VARCHAR(40) NOT NULL,
  application_ref VARCHAR(40) NOT NULL,
  project_id VARCHAR(64) NOT NULL,
  project_name VARCHAR(80) NOT NULL,
  selected_plan VARCHAR(120) NOT NULL,
  units_count INT NOT NULL DEFAULT 1,
  token_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  total_price DECIMAL(14,2) NOT NULL DEFAULT 0,
  full_name VARCHAR(160) NOT NULL,
  mobile VARCHAR(20) NOT NULL,
  email VARCHAR(190) NOT NULL,
  payment_status VARCHAR(16) NOT NULL DEFAULT 'UNPAID',
  booking_type VARCHAR(32) NOT NULL DEFAULT 'UNPAID_ADMIN_APPROVED',
  booking_status VARCHAR(16) NOT NULL DEFAULT 'CONFIRMED',
  approved_by VARCHAR(190) NOT NULL,
  approved_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  UNIQUE KEY uq_unpaid_bookings_number (booking_number),
  UNIQUE KEY uq_unpaid_bookings_application (application_id),
  KEY idx_unpaid_bookings_project (project_id, selected_plan),
  CONSTRAINT fk_unpaid_bookings_application FOREIGN KEY (application_id) REFERENCES unpaid_booking_applications (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_unpaid_bookings_project FOREIGN KEY (project_id) REFERENCES projects (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_unpaid_bookings_payment CHECK (payment_status = 'UNPAID'),
  CONSTRAINT chk_unpaid_bookings_type CHECK (booking_type = 'UNPAID_ADMIN_APPROVED'),
  CONSTRAINT chk_unpaid_bookings_numbers CHECK (units_count >= 1 AND token_amount >= 0 AND total_price >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Own sequences (the paid booking counter registration_seq is not used)
INSERT IGNORE INTO counters (name, value) VALUES ('unpaid_application_seq', 0);
INSERT IGNORE INTO counters (name, value) VALUES ('unpaid_booking_seq', 0);
