-- No foreign key to live entries: history survives cancellation.
CREATE TABLE IF NOT EXISTS accounting_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ledger_id BIGINT UNSIGNED NOT NULL,
  action ENUM('CREATE','EDIT','CANCEL') NOT NULL,
  actor_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(500) NULL,
  before_data LONGTEXT NULL,
  after_data LONGTEXT NULL,
  recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_accounting_history_entry (ledger_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
