-- Add opaque share_token for unlisted P2P-shared templates so auto-increment
-- template IDs cannot be enumerated without the bearer share token.
ALTER TABLE templates ADD COLUMN share_token TEXT DEFAULT NULL;

UPDATE templates
SET share_token = lower(hex(randomblob(16)))
WHERE visibility = 'unlisted' AND share_token IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_templates_share_token
  ON templates(share_token)
  WHERE share_token IS NOT NULL;
