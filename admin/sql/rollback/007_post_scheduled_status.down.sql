-- Undo for migrations/007_post_scheduled_status.sql. Run by hand: psql "$DATABASE_URL" -f this file.
-- Undo 007: scheduled posts go back to draft, then the old constraint comes back.
BEGIN;
UPDATE posts SET status = 'draft', published_at = NULL WHERE status = 'scheduled';
DROP INDEX IF EXISTS idx_posts_scheduled;
ALTER TABLE posts DROP CONSTRAINT IF EXISTS posts_status_check;
ALTER TABLE posts ADD CONSTRAINT posts_status_check CHECK (status IN ('draft', 'published'));
DELETE FROM schema_migrations WHERE name = '007_post_scheduled_status.sql';
COMMIT;
