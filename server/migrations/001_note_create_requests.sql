-- 在已建表的 MariaDB 库中、部署新版前执行。仅保留彻底删除笔记的请求编号，不保留内容。
CREATE TABLE IF NOT EXISTS note_create_requests (
  account_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) NOT NULL,
  PRIMARY KEY (account_id, request_id),
  CONSTRAINT fk_note_create_request_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 定时清除以整个数据库的删除时间范围扫描，不依赖账号前缀。
ALTER TABLE notes ADD INDEX IF NOT EXISTS idx_note_deleted (deleted_at, account_id);
