-- Click quality (2026-12): every affiliate click is stored, and the ones that look
-- fake are flagged instead of counted. See src/routes/clickTrackingRoute.js.
--   source  'tour' | 'article' | 'landing'  (where the button was)
--   visitor salted hash of IP + user agent, changes daily (no IP is stored)
--   flag    NULL = real click; 'bot' | 'burst' | 'repeat' | 'unknown' = left out of counts
ALTER TABLE click_logs ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE click_logs ADD COLUMN IF NOT EXISTS visitor TEXT;
ALTER TABLE click_logs ADD COLUMN IF NOT EXISTS flag TEXT;

-- Older rows: a link inside an article has post_slug, everything else came from a tour page.
-- (Landing-page clicks before this change were logged as tour clicks and can't be told apart.)
UPDATE click_logs SET source = CASE WHEN post_slug IS NOT NULL THEN 'article' ELSE 'tour' END WHERE source IS NULL;

-- Older rows have no visitor, so they are cleaned up by timing alone:
--   burst  = more than 10 clicks site-wide within a minute of each other (a crawler run; the whole run is flagged)
--   repeat = the same button (same tour/article + platform) clicked again within 2 minutes
UPDATE click_logs c SET flag = 'burst'
FROM (SELECT id, count(*) OVER (ORDER BY clicked_at RANGE BETWEEN interval '1 minute' PRECEDING AND interval '1 minute' FOLLOWING) AS n
      FROM click_logs WHERE visitor IS NULL) x
WHERE c.id = x.id AND x.n > 10 AND c.flag IS NULL;

UPDATE click_logs c SET flag = 'repeat'
FROM (SELECT id, clicked_at - lag(clicked_at) OVER (PARTITION BY coalesce(tour_slug, ''), coalesce(post_slug, ''), platform ORDER BY clicked_at) AS gap
      FROM click_logs WHERE visitor IS NULL) x
WHERE c.id = x.id AND x.gap < interval '2 minutes' AND c.flag IS NULL;

CREATE INDEX IF NOT EXISTS idx_click_logs_flag ON click_logs(flag);
CREATE INDEX IF NOT EXISTS idx_click_logs_source ON click_logs(source);
