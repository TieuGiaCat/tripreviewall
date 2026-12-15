const db = require("../db"); // db.query (not destructured) so tests can stub it

const PLATFORMS = new Set(["fareharbor", "tripadvisor", "getyourguide", "viator"]);

// Only ever redirect to a domain one of our affiliate partners actually
// owns — this endpoint takes a URL from a query string, so without this
// whitelist it would be an open redirect (a spammer could craft a link like
// tripreviewall.com/api/track-click?url=https://evil.com and use our
// trusted domain to mask a phishing link).
// Exact registrable domains. A host is allowed only if it IS one of these or
// a real subdomain of one ("www.viator.com"). The old check used a bare
// endsWith("viator.com"), which also let "evilviator.com" through.
const ALLOWED_DOMAINS = ["fareharbor.com", "tripadvisor.com", "getyourguide.com", "viator.com"];

function isAllowedDestination(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "https:") return false;
    if (u.username || u.password) return false; // no "https://viator.com@evil.com" tricks
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    return ALLOWED_DOMAINS.some((d) => host === d || host.endsWith("." + d));
  } catch (err) {
    return false;
  }
}

/* ---- Keeping click analytics honest (A9, extended 2026-12) ----
   Every click is stored, but a click that looks fake gets a `flag` and is left
   out of the counts (Analytics page and the MCP affiliate_click_stats tool):
     bot      known crawler / script user agent, no user agent, not a browser
              ("Mozilla/" missing) or no Accept-Language header
     burst    the same IP sent more than CLICK_LIMIT clicks in the last minute
     repeat   the same visitor clicked the same button again within REPEAT_MS
     unknown  the tour / article / landing page isn't live
   The visitor is ALWAYS redirected — these checks only decide what is counted.
   `visitor` is a salted hash of IP + user agent that changes every day, so no
   IP address is ever stored. `source` says where the click came from:
   tour (tour page), article (link inside a blog post) or landing (ad landing page). */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { getClientIp } = require("../utils");
const { SITE_ROOT } = require("../siteConfig");

const CLICK_LIMIT = 10;
const CLICK_WINDOW_MS = 60 * 1000;
const REPEAT_MS = 30 * 60 * 1000;
const clickHits = new Map(); // ip -> [timestamps]
const lastClick = new Map(); // visitor|source|slug|platform -> timestamp
setInterval(() => {
  const now = Date.now();
  for (const [ip, hits] of clickHits) {
    const fresh = hits.filter((t) => now - t < CLICK_WINDOW_MS);
    if (fresh.length) clickHits.set(ip, fresh); else clickHits.delete(ip);
  }
  for (const [k, t] of lastClick) if (now - t >= REPEAT_MS) lastClick.delete(k);
}, 5 * 60 * 1000).unref();

// Published slugs per table, refreshed every 5 minutes.
const slugCaches = { tours: { set: null, at: 0 }, posts: { set: null, at: 0 } };
async function isPublishedSlug(slug, table = "tours") {
  if (!slug) return false;
  const cache = slugCaches[table];
  if (!cache.set || Date.now() - cache.at > 5 * 60 * 1000) {
    try {
      const r = await db.query(`SELECT slug FROM ${table === "posts" ? "posts" : "tours"} WHERE status = 'published'`);
      cache.set = new Set(r.rows.map((x) => x.slug));
      cache.at = Date.now();
    } catch (err) {
      console.error("[click-tracking] could not load slugs:", err.message);
      return true; // DB hiccup: don't drop real clicks
    }
  }
  return cache.set.has(slug);
}

/** A landing page is a static folder /<slug>/index.html in the site root (see deploy/nginx/tripreviewall-landings.conf). */
function isLandingSlug(slug) {
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug || "")) return false;
  try { return fs.statSync(path.join(SITE_ROOT, slug, "index.html")).isFile(); } catch (e) { return false; }
}

const BOT_UA = /bot|crawl|spider|slurp|facebookexternalhit|preview|headless|python|curl|wget|httpclient|monitor|scrapy|axios|node-fetch|undici|go-http|java\/|okhttp|libwww|phantom|selenium|puppeteer|playwright|lighthouse|pingdom|uptime|semrush|ahrefs|dataforseo|bytespider|petal|googleother|inspectiontool|mediapartners/i;

function isBot(req) {
  const ua = String(req.headers["user-agent"] || "");
  if (!ua || BOT_UA.test(ua) || !/Mozilla\//.test(ua)) return true;
  return !req.headers["accept-language"];
}

const SALT = crypto.createHash("sha256").update(process.env.DATABASE_URL || crypto.randomBytes(16).toString("hex")).digest("hex");
function visitorId(ip, ua) {
  const day = new Date().toISOString().slice(0, 10);
  return crypto.createHash("sha256").update(`${SALT}|${day}|${ip}|${ua}`).digest("hex").slice(0, 16);
}

/**
 * Decides whether a click counts. Returns { visitor, flag } — flag is null for
 * a real click, otherwise "bot" | "burst" | "repeat" | "unknown".
 */
async function classifyClick(req, { source, slug, platform }) {
  const ip = getClientIp(req);
  const ua = String(req.headers["user-agent"] || "").slice(0, 400);
  const visitor = visitorId(ip, ua);
  if (isBot(req)) return { visitor, flag: "bot" };

  const now = Date.now();
  const hits = (clickHits.get(ip) || []).filter((t) => now - t < CLICK_WINDOW_MS);
  hits.push(now);
  clickHits.set(ip, hits);
  if (hits.length > CLICK_LIMIT) return { visitor, flag: "burst" };

  const key = `${visitor}|${source}|${slug}|${platform}`;
  const prev = lastClick.get(key);
  lastClick.set(key, now);
  if (prev && now - prev < REPEAT_MS) return { visitor, flag: "repeat" };

  let live;
  if (source === "article") live = await isPublishedSlug(slug, "posts");
  else if (source === "landing") live = isLandingSlug(slug) || (await isPublishedSlug(slug, "tours"));
  else live = await isPublishedSlug(slug, "tours");
  return { visitor, flag: live ? null : "unknown" };
}

/**
 * Records one click. source: "tour" | "article" | "landing" | "operator"; slug is the tour
 * slug (tour, landing) or the article slug (article).
 */
async function recordClick(req, { source, slug, platform }) {
  try {
    const { visitor, flag } = await classifyClick(req, { source, slug, platform });
    const col = source === "article" ? "post_slug" : "tour_slug";
    try {
      await db.query(`INSERT INTO click_logs (${col}, platform, source, visitor, flag) VALUES ($1, $2, $3, $4, $5)`,
        [slug, platform, source, visitor, flag]);
    } catch (err) {
      if (err.code !== "42703") throw err;
      // Migration 005 not applied yet: old table, keep the old behaviour (real clicks only).
      if (!flag) await db.query(`INSERT INTO click_logs (${col}, platform) VALUES ($1, $2)`, [slug, platform]);
    }
  } catch (err) {
    console.error("[click-tracking] failed to log click:", err.message);
  }
}

/**
 * GET /api/track-click?tour=<slug>&platform=<fareharbor|tripadvisor|getyourguide|viator>&url=<encoded destination>
 * Public, unauthenticated. Logs the click (best-effort — never blocks the
 * redirect if logging fails) then 302s the visitor on to the real booking
 * link. Every "Check Availability" button on a Tour Detail page points here
 * instead of the affiliate URL directly.
 */
async function trackClick(req, res, urlObj) {
  const tourSlug = (urlObj.searchParams.get("tour") || "").slice(0, 200) || null;
  const platform = urlObj.searchParams.get("platform") || "";
  const destination = urlObj.searchParams.get("url") || "";

  if (!PLATFORMS.has(platform) || !isAllowedDestination(destination)) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Invalid tracking link.");
    return;
  }

  // src=operator: the button was on a company page (/operators/<slug>), slug is still the tour's.
  await recordClick(req, { source: urlObj.searchParams.get("src") === "operator" ? "operator" : "tour", slug: tourSlug, platform });

  res.writeHead(302, { Location: destination, "X-Robots-Tag": "noindex", "Cache-Control": "no-store" });
  res.end();
}

/**
 * POST /api/log-click?tour=<slug>&platform=fareharbor
 * POST /api/log-click?post=<article-slug>&platform=viator   (link inside an article — js/article.js)
 * POST /api/log-click?tour=<slug>&platform=fareharbor&src=landing   (ad landing page /<slug>)
 * Public, unauthenticated, fire-and-forget (called via navigator.sendBeacon
 * from the client). Logs the click WITHOUT redirecting — used only for the
 * FareHarbor "Check Availability" button, whose href must point directly at
 * fareharbor.com (not through our redirect) so FareHarbor's own lightframe
 * script recognizes and intercepts the click to show the booking iframe.
 */
async function logClick(req, res, urlObj) {
  const tourSlug = (urlObj.searchParams.get("tour") || "").slice(0, 200) || null;
  const postSlug = (urlObj.searchParams.get("post") || "").slice(0, 200) || null;
  const platform = urlObj.searchParams.get("platform") || "";

  if (!PLATFORMS.has(platform)) {
    res.writeHead(204);
    res.end();
    return;
  }

  if (postSlug) await recordClick(req, { source: "article", slug: postSlug, platform });
  else await recordClick(req, { source: urlObj.searchParams.get("src") === "landing" ? "landing" : "tour", slug: tourSlug, platform });

  res.writeHead(204);
  res.end();
}

module.exports = { trackClick, logClick, classifyClick, isBot, _reset: () => { clickHits.clear(); lastClick.clear(); slugCaches.tours.set = null; slugCaches.posts.set = null; } };
