/**
 * Scheduled publishing for blog posts.
 *
 * A post with status 'scheduled' has its planned go-live time in published_at.
 * The admin server checks every minute (startPostScheduler, started from
 * server.js) and publishes every scheduled post whose time has come: status
 * becomes 'published', the article page and listing pages are rebuilt.
 * A check also runs at start-up, so a post that came due while the server was
 * down goes live as soon as it is back.
 *
 * Times are entered and shown in Hawaii time (HST, UTC-10, no daylight saving).
 * "Next free day" picks the first day from today that has no post published or
 * scheduled yet, at BLOG_PUBLISH_TIME (HST, default 07:00 = 10 AM Pacific,
 * 1 PM Eastern), so a batch of articles goes out one a day.
 */
const db = require("../db"); // db.query (not destructured) so tests can stub it

const HST_OFFSET_MS = 10 * 60 * 60 * 1000; // Hawaii is UTC-10 all year
const CHECK_EVERY_MS = 60 * 1000;
const MIN_LEAD_MS = 5 * 60 * 1000;          // "next free day" never picks a slot less than 5 min away
const SCHEDULER_USER = { userId: null, email: "scheduler" };

function publishTime() {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(process.env.BLOG_PUBLISH_TIME || "07:00").trim());
  const h = m ? Number(m[1]) : 7, min = m ? Number(m[2]) : 0;
  return h < 24 && min < 60 ? { h, min } : { h: 7, min: 0 };
}

/** "YYYY-MM-DD" of the Hawaii calendar day that `date` falls on. */
function hstDayKey(date) {
  return new Date(new Date(date).getTime() - HST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The daily publish slot (BLOG_PUBLISH_TIME, HST) on a Hawaii day "YYYY-MM-DD". */
function slotOnDay(dayKey) {
  const { h, min } = publishTime();
  const [y, mo, d] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, min) + HST_OFFSET_MS);
}

function addDays(dayKey, n) {
  const [y, mo, d] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * First daily slot from `now` on a Hawaii day not in `takenDays` (a Set of
 * "YYYY-MM-DD"). Pure, so it is easy to test.
 */
function nextFreeSlot(takenDays, now = new Date()) {
  let day = hstDayKey(now);
  for (let i = 0; i < 3660; i++, day = addDays(day, 1)) {
    if (takenDays.has(day)) continue;
    const slot = slotOnDay(day);
    if (slot.getTime() - now.getTime() >= MIN_LEAD_MS) return slot;
  }
  throw new Error("No free publishing day in the next 10 years.");
}

/** Parses an <input type="datetime-local"> value ("2026-12-17T07:00") as Hawaii time. */
function parseHstLocal(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/.exec(String(value || "").trim());
  if (!m) return null;
  const [, y, mo, d, h, min] = m.map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d, h, min) + HST_OFFSET_MS);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Value for <input type="datetime-local"> showing `date` in Hawaii time. */
function toHstLocalInput(date) {
  if (!date) return "";
  return new Date(new Date(date).getTime() - HST_OFFSET_MS).toISOString().slice(0, 16);
}

/** "Wed, Dec 17, 2026, 7:00 AM HST" */
function formatHst(date) {
  if (!date) return "";
  return new Date(date).toLocaleString("en-US", {
    timeZone: "Pacific/Honolulu", weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  }) + " HST";
}

/**
 * Parses a publish time given to the MCP connector: "next" (next free day),
 * an ISO 8601 time with an offset or Z ("2026-12-18T07:00:00-10:00"), or a
 * time without an offset, read as Hawaii time ("2026-12-18T07:00").
 * Returns { date } or { next: true } or null when it can't be read.
 */
function parsePublishAt(value) {
  const s = String(value == null ? "" : value).trim();
  if (!s) return null;
  if (/^next(_free_day)?$/i.test(s)) return { next: true };
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : { date: d };
  }
  const d = parseHstLocal(s);
  return d ? { date: d } : null;
}

/** Hawaii days that already have a post published or scheduled (from yesterday on). */
async function takenDays(excludePostId = null) {
  const r = await db.query(
    `SELECT id, published_at FROM posts
     WHERE status IN ('scheduled', 'published') AND published_at >= now() - interval '2 days'`
  );
  return new Set(r.rows.filter((row) => !excludePostId || row.id !== excludePostId).map((row) => hstDayKey(row.published_at)));
}

/** Title + slug of another post already going out on the same Hawaii day, if any. */
async function sameDayPost(date, excludePostId = null) {
  const day = hstDayKey(date);
  const r = await db.query(
    `SELECT id, slug, status, published_at, data->>'title' AS title FROM posts
     WHERE status IN ('scheduled', 'published') AND published_at BETWEEN $1::timestamptz - interval '1 day' AND $1::timestamptz + interval '1 day'`,
    [new Date(date).toISOString()]
  );
  return r.rows.find((row) => row.id !== excludePostId && hstDayKey(row.published_at) === day) || null;
}

/** Scheduled posts, soonest first. */
async function scheduledPosts() {
  const r = await db.query(
    `SELECT id, slug, published_at, data->>'title' AS title FROM posts WHERE status = 'scheduled' ORDER BY published_at ASC`
  );
  return r.rows;
}

/**
 * Publishes every scheduled post whose time has come. The UPDATE … RETURNING
 * claims each post once, so two overlapping runs can't publish a post twice.
 */
async function publishDuePosts() {
  const due = await db.query(
    `UPDATE posts SET status = 'published', updated_at = now()
     WHERE status = 'scheduled' AND published_at <= now()
     RETURNING slug, status, category, island_tag, content_format, published_at, updated_at, data`
  );
  if (!due.rows.length) return [];
  const { generatePostFile, regenerateListingPages } = require("../ssr/generator");
  const { logAudit } = require("../auditLog");
  for (const row of due.rows) {
    try {
      await generatePostFile(row);
    } catch (err) {
      console.error(`[scheduler] page for "${row.slug}" failed:`, err.message);
    }
    await logAudit(SCHEDULER_USER, "update", "post", row.slug,
      `Scheduled post "${(row.data && row.data.title) || row.slug}" went live (planned ${formatHst(row.published_at)})`);
    console.log(`[scheduler] Published scheduled post "${row.slug}".`);
  }
  try {
    await regenerateListingPages();
  } catch (err) {
    console.error("[scheduler] listing pages failed:", err.message);
  }
  return due.rows.map((r) => r.slug);
}

let timer = null;
let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    await publishDuePosts();
  } catch (err) {
    console.error("[scheduler] check failed:", err.message);
  } finally {
    running = false;
  }
}

function startPostScheduler() {
  if (timer || process.env.POST_SCHEDULER === "off") return;
  tick();
  timer = setInterval(tick, CHECK_EVERY_MS);
  timer.unref();
}

function stopPostScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  HST_OFFSET_MS, hstDayKey, slotOnDay, nextFreeSlot, parseHstLocal, toHstLocalInput, formatHst, parsePublishAt,
  takenDays, sameDayPost, scheduledPosts, publishDuePosts, startPostScheduler, stopPostScheduler,
};
