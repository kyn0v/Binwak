-- 0002: additive V2 columns and missing indexes (expand-and-contract compatible).
-- Preserves all V1 tables and columns while introducing V2 board/cell/template
-- fields and indexes for media reference lookups and plaza sorting.

ALTER TABLE boards ADD COLUMN source_template_id INTEGER DEFAULT NULL REFERENCES templates(id) ON DELETE SET NULL;

ALTER TABLE cells ADD COLUMN note TEXT NOT NULL DEFAULT '';
ALTER TABLE cells ADD COLUMN location_name TEXT NOT NULL DEFAULT '';

ALTER TABLE templates ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public';

CREATE INDEX IF NOT EXISTS idx_cells_image_name ON cells(image_name);
CREATE INDEX IF NOT EXISTS idx_cells_illustration_path ON cells(illustration_path);
CREATE INDEX IF NOT EXISTS idx_template_cells_image_path ON template_cells(image_path);
CREATE INDEX IF NOT EXISTS idx_illustrations_image_path ON illustrations(image_path);
CREATE INDEX IF NOT EXISTS idx_templates_plaza_recommend ON templates(status, visibility, is_pinned DESC, favorite_count DESC, use_count DESC);
