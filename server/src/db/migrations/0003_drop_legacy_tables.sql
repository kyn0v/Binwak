-- 0003: drop retired V1 tables (webhooks, word_banks, illustrations).
-- Idempotent via IF EXISTS so it succeeds on both fresh V2 databases and upgraded V1 databases.
DROP TABLE IF EXISTS webhooks;
DROP TABLE IF EXISTS word_banks;
DROP TABLE IF EXISTS illustrations;
