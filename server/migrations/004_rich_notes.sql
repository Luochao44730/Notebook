-- 文本索引继续使用 body；旧笔记无需回填 Delta。
ALTER TABLE notes ADD COLUMN IF NOT EXISTS rich_delta JSON NULL AFTER body;

-- 文件位于私有目录；元数据和引用随账号及笔记版本变动。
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
