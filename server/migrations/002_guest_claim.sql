-- 先应用 001，再对已建库执行本文件。原有微信账号、会话和公开编号保持不变。
ALTER TABLE accounts
  MODIFY COLUMN openid VARCHAR(64) NULL,
  ADD COLUMN IF NOT EXISTS public_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD UNIQUE INDEX IF NOT EXISTS uk_account_public_id (public_id);

ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS kind ENUM('guest', 'wechat') NOT NULL DEFAULT 'wechat',
  ADD COLUMN IF NOT EXISTS guest_claimed_by BIGINT UNSIGNED NULL;

-- 仅记录合并时撞号的请求及其来源；保留目标和原有两份笔记。
CREATE TABLE IF NOT EXISTS note_create_request_conflicts (
  account_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) NOT NULL,
  origin_account_id BIGINT UNSIGNED NOT NULL,
  note_id VARCHAR(32) NULL,
  PRIMARY KEY (account_id, request_id, origin_account_id),
  CONSTRAINT fk_note_request_conflict_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
