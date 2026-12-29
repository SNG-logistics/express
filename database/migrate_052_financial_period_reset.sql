-- Additive financial-period reset.  No ledger, expense, capital or wallet row is deleted or overwritten.
CREATE TABLE IF NOT EXISTS financial_periods (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  currency CHAR(3) NOT NULL,
  starts DATE NOT NULL,
  ends_previous DATE NULL,
  state ENUM('ACTIVE','CLOSED') NOT NULL DEFAULT 'ACTIVE',
  opening_cash DECIMAL(15,2) NOT NULL DEFAULT 0,
  opening_bank DECIMAL(15,2) NOT NULL DEFAULT 0,
  snapshot LONGTEXT NULL,
  backup_digest CHAR(64) NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  closed_by BIGINT UNSIGNED NULL,
  closed_at TIMESTAMP NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_financial_period_currency (currency, starts),
  KEY ix_financial_period_state (currency,state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS financial_period_backups (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  period_id BIGINT UNSIGNED NOT NULL,
  currency CHAR(3) NOT NULL,
  digest CHAR(64) NOT NULL,
  snapshot LONGTEXT NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_period_backup(period_id),
  KEY ix_period_backup_currency(currency)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS financial_period_investors (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  period_id BIGINT UNSIGNED NOT NULL,
  currency CHAR(3) NOT NULL,
  name VARCHAR(120) NOT NULL,
  old_confirmed DECIMAL(15,2) NOT NULL DEFAULT 0,
  old_pending DECIMAL(15,2) NOT NULL DEFAULT 0,
  new_investment DECIMAL(15,2) NOT NULL DEFAULT 0,
  accumulated_confirmed DECIMAL(15,2) NOT NULL DEFAULT 0,
  total_due DECIMAL(15,2) NOT NULL DEFAULT 0,
  returned_amount DECIMAL(15,2) NOT NULL DEFAULT 0,
  remaining_due DECIMAL(15,2) NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_period_investor(period_id,name),
  KEY ix_period_investor_currency(currency,name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS financial_investment_transactions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  investor_id BIGINT UNSIGNED NOT NULL,
  period_id BIGINT UNSIGNED NOT NULL,
  currency CHAR(3) NOT NULL,
  tx_type ENUM('OLD_CONFIRMED','OLD_PENDING','NEW_INVESTMENT','RETURN') NOT NULL,
  amount DECIMAL(15,2) NOT NULL,
  occurred DATE NOT NULL,
  reference_no VARCHAR(100) NULL,
  document_id BIGINT UNSIGNED NULL,
  ledger_id BIGINT UNSIGNED NULL,
  state ENUM('RECORDED','PENDING','VERIFIED','APPROVED','PAID','VOID') NOT NULL DEFAULT 'RECORDED',
  created_by BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_investment_reference(currency,reference_no),
  KEY ix_investment_investor(investor_id,tx_type),
  KEY ix_investment_period(period_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS financial_old_balances (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  period_id BIGINT UNSIGNED NOT NULL,
  currency CHAR(3) NOT NULL,
  category ENUM('OLD_INVESTMENT_PENDING','OWNER_DUE','INVESTOR_DUE','ADVANCE_UNCLEARED','MERCHANT_SHIPPING','TAX_REFUND','EXPENSE_PENDING','OTHER') NOT NULL,
  title VARCHAR(120) NOT NULL,
  original_amount DECIMAL(15,2) NOT NULL,
  remaining_amount DECIMAL(15,2) NOT NULL,
  state ENUM('PENDING','VERIFIED','PART_PAID','PAID','VOID') NOT NULL DEFAULT 'PENDING',
  source_key VARCHAR(80) NULL,
  document_id BIGINT UNSIGNED NULL,
  ledger_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY ix_old_balance_period(period_id,category),
  KEY ix_old_balance_source(currency,source_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
