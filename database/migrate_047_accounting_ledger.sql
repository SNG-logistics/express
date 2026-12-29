-- ═══════════════════════════════════════════════════════════════════════
-- SNG Logistics — Migration 047: Company Accounting Ledger & Wallets
-- Supports:
--   1. Separate THB / LAK / USD wallets (account_wallets)
--   2. Unified ledger with Income / Expense / Transfer (ledger_entries)
--   3. Automatic running balance calculation per wallet
--   4. Linking orders / trips / expenses for real trip profit reporting
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS account_wallets (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code            VARCHAR(40) NOT NULL,
  name            VARCHAR(120) NOT NULL,
  currency        ENUM('THB','LAK','USD') NOT NULL DEFAULT 'THB',
  opening_balance DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  is_active       TINYINT(1) NOT NULL DEFAULT 1,
  notes           VARCHAR(255) DEFAULT NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_account_wallets_code (code),
  KEY idx_account_wallets_currency (currency, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed default THB, LAK, and USD wallets (idempotent)
INSERT IGNORE INTO account_wallets (code, name, currency, opening_balance, is_active, notes) VALUES
  ('THB_CASH', 'กระเป๋าเงินบาท (THB)', 'THB', 0.00, 1, 'บัญชี/เงินสดหลักสกุลบาท'),
  ('LAK_CASH', 'กระเป๋าเงินกีบ (LAK)', 'LAK', 0.00, 1, 'บัญชี/เงินสดหลักสกุลกีบ'),
  ('USD_CASH', 'กระเป๋าเงินดอลลาร์ (USD)', 'USD', 0.00, 1, 'บัญชี/เงินสดสกุลดอลลาร์');

CREATE TABLE IF NOT EXISTS ledger_entries (
  id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  wallet_id         INT UNSIGNED NOT NULL,
  entry_date        DATE NOT NULL,
  entry_type        ENUM('INCOME','EXPENSE','TRANSFER_IN','TRANSFER_OUT') NOT NULL,
  category          VARCHAR(40) NOT NULL DEFAULT 'ADMIN',
  title             VARCHAR(180) NOT NULL,
  description       TEXT DEFAULT NULL,
  amount            DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  currency          ENUM('THB','LAK','USD') NOT NULL DEFAULT 'THB',
  trip_id           BIGINT UNSIGNED DEFAULT NULL,
  order_id          BIGINT UNSIGNED DEFAULT NULL,
  expense_id        BIGINT UNSIGNED DEFAULT NULL,
  counterparty      VARCHAR(180) DEFAULT NULL,
  transfer_group_id VARCHAR(64) DEFAULT NULL,
  receipt_image     VARCHAR(255) DEFAULT NULL,
  created_by        BIGINT UNSIGNED DEFAULT NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_ledger_wallet_date (wallet_id, entry_date, id),
  KEY idx_ledger_type_date (entry_type, entry_date),
  KEY idx_ledger_trip (trip_id),
  KEY idx_ledger_order (order_id),
  KEY idx_ledger_expense (expense_id),
  KEY idx_ledger_transfer_group (transfer_group_id),
  CONSTRAINT fk_ledger_wallet FOREIGN KEY (wallet_id) REFERENCES account_wallets(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Add optional wallet_id column to expenses (idempotent)
SET @exist := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'expenses'
    AND column_name = 'wallet_id'
);
SET @sql := IF(@exist = 0,
  'ALTER TABLE expenses ADD COLUMN wallet_id INT UNSIGNED NULL DEFAULT NULL AFTER currency',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Backfill existing expenses into ledger_entries (idempotent)
INSERT INTO ledger_entries (
  wallet_id, entry_date, entry_type, category, title, description,
  amount, currency, trip_id, expense_id, counterparty, receipt_image, created_by, created_at
)
SELECT
  COALESCE(e.wallet_id, w.id) AS wallet_id,
  COALESCE(e.expense_date, DATE(e.created_at)) AS entry_date,
  'EXPENSE' AS entry_type,
  COALESCE(e.category, 'ADMIN') AS category,
  COALESCE(NULLIF(TRIM(e.type), ''), 'รายจ่าย') AS title,
  e.description,
  e.amount,
  COALESCE(e.currency, 'THB') AS currency,
  e.trip_id,
  e.id AS expense_id,
  e.paid_by AS counterparty,
  e.receipt_image,
  e.created_by,
  e.created_at
FROM expenses e
LEFT JOIN account_wallets w ON w.code = CASE COALESCE(e.currency, 'THB')
  WHEN 'LAK' THEN 'LAK_CASH'
  WHEN 'USD' THEN 'USD_CASH'
  ELSE 'THB_CASH'
END
LEFT JOIN ledger_entries le ON le.expense_id = e.id AND le.entry_type = 'EXPENSE'
WHERE le.id IS NULL AND w.id IS NOT NULL;
