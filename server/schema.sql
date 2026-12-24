-- 落笔账号、会话和业务数据。时间用毫秒时间戳，便于和小程序已有字段对齐。

CREATE TABLE IF NOT EXISTS accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  openid VARCHAR(64) NULL,
  public_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at BIGINT NOT NULL,
  UNIQUE KEY uk_openid (openid),
  UNIQUE KEY uk_account_public_id (public_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account_id BIGINT UNSIGNED NOT NULL,
  token CHAR(64) NOT NULL,
  expires_at BIGINT NOT NULL,
  revoked TINYINT NOT NULL DEFAULT 0,
  kind ENUM('guest', 'wechat') NOT NULL DEFAULT 'wechat',
  guest_claimed_by BIGINT UNSIGNED NULL,
  created_at BIGINT NOT NULL,
  UNIQUE KEY uk_token (token),
  KEY idx_session_account (account_id),
  CONSTRAINT fk_session_account FOREIGN KEY (account_id) REFERENCES accounts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS folders (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  account_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(64) NOT NULL,
  created_at BIGINT NOT NULL,
  UNIQUE KEY uk_folder_name (account_id, name),
  CONSTRAINT fk_folder_account FOREIGN KEY (account_id) REFERENCES accounts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS notes (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  account_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) NULL,
  title VARCHAR(200) NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  rich_delta JSON NULL,
  tag VARCHAR(32) NOT NULL DEFAULT '',
  folder_id VARCHAR(32) NULL,
  pinned TINYINT NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  deleted_at BIGINT NOT NULL DEFAULT 0,
  UNIQUE KEY uk_note_request (account_id, request_id),
  KEY idx_note_account (account_id, deleted_at, updated_at),
  KEY idx_note_deleted (deleted_at, account_id),
  CONSTRAINT fk_note_account FOREIGN KEY (account_id) REFERENCES accounts (id),
  CONSTRAINT fk_note_folder FOREIGN KEY (folder_id) REFERENCES folders (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tasks (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  note_id VARCHAR(32) NOT NULL,
  text VARCHAR(500) NOT NULL,
  done TINYINT NOT NULL DEFAULT 0,
  sort_order INT NOT NULL,
  KEY idx_task_note (note_id, sort_order),
  CONSTRAINT fk_task_note FOREIGN KEY (note_id) REFERENCES notes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS settings (
  account_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  font_size VARCHAR(16) NOT NULL DEFAULT 'standard',
  sort_order VARCHAR(16) NOT NULL DEFAULT 'newest',
  CONSTRAINT fk_settings_account FOREIGN KEY (account_id) REFERENCES accounts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 只保留彻底删除的创建请求编号，阻止离线重试重新创建已删除笔记。
CREATE TABLE IF NOT EXISTS note_create_requests (
  account_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) NOT NULL,
  PRIMARY KEY (account_id, request_id),
  CONSTRAINT fk_note_create_request_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 合并时撞号的请求另存来源，避免任何一个来源重试时返回另一条笔记。
CREATE TABLE IF NOT EXISTS note_create_request_conflicts (
  account_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) NOT NULL,
  origin_account_id BIGINT UNSIGNED NOT NULL,
  note_id VARCHAR(32) NULL,
  PRIMARY KEY (account_id, request_id, origin_account_id),
  CONSTRAINT fk_note_request_conflict_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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

-- 私有附件元数据。笔记只持有已授权图片的编号，文件不进入公开目录。
CREATE TABLE IF NOT EXISTS note_images (
  id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  account_id BIGINT UNSIGNED NOT NULL,
  file_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  mime VARCHAR(32) NOT NULL,
  size INT UNSIGNED NOT NULL,
  touched_at BIGINT NOT NULL,
  UNIQUE KEY uk_note_image_file (file_key),
  KEY idx_note_image_owner (account_id),
  KEY idx_note_image_expiration (touched_at),
  CONSTRAINT fk_note_image_owner FOREIGN KEY (account_id) REFERENCES accounts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS note_image_refs (
  note_id VARCHAR(32) NOT NULL,
  image_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (note_id, image_id),
  KEY idx_note_image_ref (image_id),
  CONSTRAINT fk_image_ref_note FOREIGN KEY (note_id) REFERENCES notes (id) ON DELETE CASCADE,
  CONSTRAINT fk_image_ref_image FOREIGN KEY (image_id) REFERENCES note_images (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 文件字节与图片元数据在同一数据库事务提交，按块规避单包限制。
CREATE TABLE IF NOT EXISTS note_image_parts (
  image_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  part_no SMALLINT UNSIGNED NOT NULL,
  payload MEDIUMBLOB NOT NULL,
  PRIMARY KEY (image_id, part_no),
  CONSTRAINT fk_image_part_image FOREIGN KEY (image_id) REFERENCES note_images (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
