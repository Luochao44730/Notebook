-- 分块保存图片，避免单张 20 MB 图片超过数据库单包限制。
-- 旧版私有目录中的图片在首次读取时迁入，不需要中断或重写既有笔记。
CREATE TABLE IF NOT EXISTS note_image_parts (
  image_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  part_no SMALLINT UNSIGNED NOT NULL,
  payload MEDIUMBLOB NOT NULL,
  PRIMARY KEY (image_id, part_no),
  CONSTRAINT fk_image_part_image FOREIGN KEY (image_id) REFERENCES note_images (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
