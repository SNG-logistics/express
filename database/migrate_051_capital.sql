-- Additive only. No existing wallet, expense or ledger row is changed.
CREATE TABLE IF NOT EXISTS capital_cycles (
 currency CHAR(3) NOT NULL PRIMARY KEY,
 starts DATE NOT NULL,
 state ENUM('REVIEW','SUBMITTED','CLOSED') NOT NULL DEFAULT 'REVIEW',
 created_by BIGINT UNSIGNED NOT NULL,
 submitted_by BIGINT UNSIGNED NULL,
 closed_by BIGINT UNSIGNED NULL,
 closed_at TIMESTAMP NULL,
 snapshot LONGTEXT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS capital_documents (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 mime VARCHAR(40) NOT NULL,
 digest CHAR(64) NOT NULL,
 uploaded_by BIGINT UNSIGNED NOT NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 KEY ix_capital_digest(digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS capital_document_parts (
 document_id BIGINT UNSIGNED NOT NULL,
 part_no INT UNSIGNED NOT NULL,
 content MEDIUMBLOB NOT NULL,
 PRIMARY KEY (document_id,part_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS capital_records (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 currency CHAR(3) NOT NULL,
 kind VARCHAR(24) NOT NULL,
 subtype VARCHAR(32) NOT NULL DEFAULT '',
 settlement VARCHAR(16) NOT NULL DEFAULT '',
 title VARCHAR(120) NOT NULL,
 amount DECIMAL(15,2) NOT NULL,
 occurred DATE NOT NULL,
 wallet_id INT UNSIGNED NULL,
 source_expense BIGINT UNSIGNED NULL,
 target_key VARCHAR(40) NULL,
 reference_no VARCHAR(100) NULL,
 reason VARCHAR(500) NULL,
 state ENUM('RECORDED','PENDING','VERIFIED','APPROVED','PAID','REJECTED','VOID') NOT NULL,
 created_by BIGINT UNSIGNED NOT NULL,
 verified_by BIGINT UNSIGNED NULL,
 approved_by BIGINT UNSIGNED NULL,
 document_id BIGINT UNSIGNED NULL,
 payment_document BIGINT UNSIGNED NULL,
 payment_ref VARCHAR(100) NULL,
 trip_id BIGINT UNSIGNED NULL,
 paid_by BIGINT UNSIGNED NULL,
 paid_on DATE NULL,
 ledger_id BIGINT UNSIGNED NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 UNIQUE KEY uq_capital_ledger(ledger_id),
 KEY ix_capital_records(currency,kind,state),
 KEY ix_capital_expense(source_expense),
 KEY ix_capital_ref(currency,reference_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS capital_events (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 currency CHAR(3) NOT NULL,
 record_id BIGINT UNSIGNED NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 action VARCHAR(32) NOT NULL,
 request_id CHAR(36) NOT NULL UNIQUE,
 details LONGTEXT NOT NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 KEY ix_capital_events(currency,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
