-- Scheduled publishing for blog posts: status 'scheduled' keeps the planned
-- go-live time in published_at; the admin server publishes it when that time
-- comes (src/lib/postSchedule.js).
ALTER TABLE posts DROP CONSTRAINT IF EXISTS posts_status_check;
ALTER TABLE posts ADD CONSTRAINT posts_status_check CHECK (status IN ('draft', 'scheduled', 'published'));
CREATE INDEX IF NOT EXISTS idx_posts_scheduled ON posts(published_at) WHERE status = 'scheduled';
