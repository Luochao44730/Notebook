-- 账目、手边卡及常用清单按微信账号隔离；NULL 为已删除，只保留版本。
CREATE TABLE IF NOT EXISTS account_records (
  account_id BIGINT UNSIGNED NOT NULL,
  collection ENUM('ledger', 'pocket', 'favorites') NOT NULL,
  record_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  version BIGINT UNSIGNED NOT NULL,
  payload LONGTEXT NULL,
  PRIMARY KEY (account_id, collection, record_id),
  CONSTRAINT fk_account_record_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
