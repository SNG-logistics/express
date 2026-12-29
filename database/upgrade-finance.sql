CREATE TABLE IF NOT EXISTS `accounting_days` (
  `business_date` date NOT NULL,
  `thb_lak` decimal(12,4) NOT NULL,
  `usd_thb` decimal(12,4) NOT NULL,
  `set_by` bigint(20) unsigned NOT NULL,
  `set_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `closed_by` bigint(20) unsigned DEFAULT NULL,
  `closed_at` timestamp NULL DEFAULT NULL,
  `snapshot` longtext DEFAULT NULL,
  `note` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`business_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `accounting_history` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `ledger_id` bigint(20) unsigned NOT NULL,
  `action` enum('CREATE','EDIT','CANCEL') NOT NULL,
  `actor_id` bigint(20) unsigned NOT NULL,
  `reason` varchar(500) DEFAULT NULL,
  `before_data` longtext DEFAULT NULL,
  `after_data` longtext DEFAULT NULL,
  `recorded_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_accounting_history_entry` (`ledger_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `accounting_requests` (
  `request_id` char(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `created_by` bigint(20) unsigned NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`request_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `finance_proofs` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `source` char(1) NOT NULL,
  `source_id` bigint(20) unsigned NOT NULL,
  `transaction_day` date NOT NULL,
  `digest` char(64) NOT NULL,
  `mime` varchar(40) NOT NULL,
  `size_bytes` int(10) unsigned NOT NULL,
  `uploaded_by` bigint(20) unsigned NOT NULL,
  `uploaded_name` varchar(180) NOT NULL,
  `uploaded_at` datetime(6) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `digest` (`digest`),
  KEY `proof_target` (`source`,`source_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `finance_proof_parts` (
  `proof_id` bigint(20) unsigned NOT NULL,
  `part_no` int(10) unsigned NOT NULL,
  `content` mediumblob NOT NULL,
  PRIMARY KEY (`proof_id`,`part_no`),
  CONSTRAINT `finance_proof_parts_ibfk_1` FOREIGN KEY (`proof_id`) REFERENCES `finance_proofs` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `finance_proof_reviews` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `proof_id` bigint(20) unsigned NOT NULL,
  `decision` enum('VERIFIED','RETURNED') NOT NULL,
  `note` varchar(500) NOT NULL,
  `reviewer_id` bigint(20) unsigned NOT NULL,
  `reviewer_name` varchar(180) NOT NULL,
  `reviewed_at` datetime(6) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `review_order` (`proof_id`,`id`),
  CONSTRAINT `finance_proof_reviews_ibfk_1` FOREIGN KEY (`proof_id`) REFERENCES `finance_proofs` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `revenue_control` (
  `id` tinyint(4) NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT 0,
  `version` bigint(20) unsigned NOT NULL DEFAULT 0,
  `last_check` datetime DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `revenue_items` (
  `order_id` bigint(20) unsigned NOT NULL,
  `trip_id` bigint(20) unsigned DEFAULT NULL,
  `currency` char(3) NOT NULL,
  `amount` decimal(15,2) NOT NULL,
  `revision` bigint(20) unsigned NOT NULL DEFAULT 1,
  `changed_at` datetime(6) DEFAULT current_timestamp(6) ON UPDATE current_timestamp(6),
  PRIMARY KEY (`order_id`),
  KEY `trip_currency` (`trip_id`,`currency`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `revenue_log` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `run_id` char(40) NOT NULL,
  `event` varchar(32) NOT NULL,
  `order_id` bigint(20) unsigned DEFAULT NULL,
  `actor_id` bigint(20) unsigned DEFAULT NULL,
  `details` longtext NOT NULL,
  `recorded_at` datetime(6) DEFAULT current_timestamp(6),
  PRIMARY KEY (`id`),
  KEY `by_run` (`run_id`),
  KEY `by_order` (`order_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE IF NOT EXISTS `revenue_receipts` (
  `payment_id` bigint(20) unsigned DEFAULT NULL,
  `ledger_id` bigint(20) unsigned NOT NULL,
  `order_id` bigint(20) unsigned NOT NULL,
  `trip_id` bigint(20) unsigned NOT NULL,
  `method` enum('cash','transfer') NOT NULL,
  `currency` char(3) NOT NULL,
  `amount` decimal(15,2) NOT NULL,
  `reference_no` varchar(120) NOT NULL,
  `request_id` char(36) NOT NULL,
  `actor_id` bigint(20) unsigned NOT NULL,
  `recorded_at` datetime(6) DEFAULT current_timestamp(6),
  PRIMARY KEY (`ledger_id`),
  UNIQUE KEY `ledger_id` (`ledger_id`),
  UNIQUE KEY `reference_no` (`reference_no`),
  UNIQUE KEY `request_id` (`request_id`),
  UNIQUE KEY `payment_once` (`payment_id`),
  KEY `order_receipts` (`order_id`),
  CONSTRAINT `revenue_receipts_ibfk_1` FOREIGN KEY (`payment_id`) REFERENCES `payments` (`id`),
  CONSTRAINT `revenue_receipts_ibfk_2` FOREIGN KEY (`ledger_id`) REFERENCES `ledger_entries` (`id`),
  CONSTRAINT `revenue_receipts_ibfk_3` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
INSERT IGNORE INTO revenue_control(id,enabled) VALUES(1,0);
UPDATE revenue_control SET enabled=0 WHERE id=1;

ALTER TABLE expenses ADD COLUMN IF NOT EXISTS funding_source ENUM('KENG','TUI','FREIGHT') NULL DEFAULT NULL;

CREATE TABLE IF NOT EXISTS trip_corrections (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 trip_id BIGINT UNSIGNED NOT NULL,
 order_id BIGINT UNSIGNED NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 reason VARCHAR(500) NOT NULL,
 before_data LONGTEXT NOT NULL,
 after_data LONGTEXT NOT NULL,
 recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 INDEX trip_history(trip_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS accounting_period_events (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 action ENUM('CLOSE','REOPEN') NOT NULL,
 business_date DATE NOT NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 reason VARCHAR(500) NOT NULL,
 saved_record LONGTEXT NOT NULL,
 recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 KEY period_date (business_date,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
