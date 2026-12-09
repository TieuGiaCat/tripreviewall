const { query } = require("../db");
const { esc } = require("../utils");
const { layout } = require("../render");

async function showAnalytics(req, res, user) {
  let totalAllTime = 0, total7d = 0, total30d = 0;
  let byPlatform = [];
  let topTours = [];
  let topPosts = [];
  let bySource = [];
  let flagged = [];
  let dbError = null;
  // Clicks flagged as bot / burst / repeat / unknown (migration 005) are left out of every count.
  let REAL = "flag IS NULL";
  let hasQuality = true;

  try {
    try { await query(`SELECT flag, source FROM click_logs LIMIT 0`); }
    catch (err) { hasQuality = false; REAL = "TRUE"; console.error("[analytics] click quality columns missing (run npm run migrate):", err.message); }

    const totalResult = await query(`SELECT count(*)::int AS n FROM click_logs WHERE ${REAL}`);
    totalAllTime = totalResult.rows[0].n;

    const total7dResult = await query(`SELECT count(*)::int AS n FROM click_logs WHERE ${REAL} AND clicked_at >= now() - interval '7 days'`);
    total7d = total7dResult.rows[0].n;

    const total30dResult = await query(`SELECT count(*)::int AS n FROM click_logs WHERE ${REAL} AND clicked_at >= now() - interval '30 days'`);
    total30d = total30dResult.rows[0].n;

    const platformResult = await query(`
      SELECT platform,
        count(*)::int AS all_time,
        count(*) FILTER (WHERE clicked_at >= now() - interval '30 days')::int AS last_30d
      FROM click_logs WHERE ${REAL} GROUP BY platform ORDER BY all_time DESC
    `);
    byPlatform = platformResult.rows;

    const topToursResult = await query(`
      SELECT cl.tour_slug, count(*)::int AS clicks, max(t.data->>'name') AS tour_name,
        ${hasQuality ? "count(*) FILTER (WHERE cl.source = 'landing')::int" : "0"} AS landing
      FROM click_logs cl
      LEFT JOIN tours t ON t.slug = cl.tour_slug
      WHERE cl.tour_slug IS NOT NULL AND ${hasQuality ? "cl.flag IS NULL" : "TRUE"}
      GROUP BY cl.tour_slug ORDER BY clicks DESC LIMIT 20
    `);
    topTours = topToursResult.rows;

    // Affiliate links clicked inside articles (needs migration 002 — skipped quietly before that).
    try {
      const topPostsResult = await query(`
        SELECT cl.post_slug, count(*)::int AS clicks,
          count(*) FILTER (WHERE cl.clicked_at >= now() - interval '30 days')::int AS last_30d,
          max(p.data->>'title') AS post_title
        FROM click_logs cl
        LEFT JOIN posts p ON p.slug = cl.post_slug
        WHERE cl.post_slug IS NOT NULL AND ${hasQuality ? "cl.flag IS NULL" : "TRUE"}
        GROUP BY cl.post_slug ORDER BY clicks DESC LIMIT 20
      `);
      topPosts = topPostsResult.rows;
    } catch (err) {
      console.error("[analytics] article clicks unavailable (run npm run migrate):", err.message);
    }

    if (hasQuality) {
      bySource = (await query(`
        SELECT coalesce(source, 'tour') AS source, count(*)::int AS all_time,
          count(*) FILTER (WHERE clicked_at >= now() - interval '30 days')::int AS last_30d
        FROM click_logs WHERE flag IS NULL GROUP BY 1 ORDER BY all_time DESC
      `)).rows;
      flagged = (await query(`
        SELECT flag, count(*)::int AS all_time,
          count(*) FILTER (WHERE clicked_at >= now() - interval '30 days')::int AS last_30d
        FROM click_logs WHERE flag IS NOT NULL GROUP BY flag ORDER BY all_time DESC
      `)).rows;
    }
  } catch (err) {
    console.error("[analytics] query failed:", err.message);
    dbError = err.message;
  }

  const platformRows = byPlatform
    .map((p) => `<tr><td style="text-transform:capitalize;">${esc(p.platform)}</td><td class="tabular">${p.all_time}</td><td class="tabular">${p.last_30d}</td></tr>`)
    .join("");

  const tourRows = topTours
    .map((t) => `<tr>
      <td>${t.tour_name ? esc(t.tour_name) : `<span style="color:var(--color-text-muted);">${esc(t.tour_slug)} (tour no longer exists)</span>`}</td>
      <td class="tabular">${t.clicks}</td><td class="tabular">${t.landing}</td>
    </tr>`)
    .join("");

  const postRows = topPosts
    .map((p) => `<tr>
      <td>${p.post_title ? `<a href="/blog/${esc(p.post_slug)}" target="_blank" rel="noopener">${esc(p.post_title)}</a>` : esc(p.post_slug)}</td>
      <td class="tabular">${p.clicks}</td><td class="tabular">${p.last_30d}</td>
    </tr>`)
    .join("");

  const SOURCE_LABELS = { tour: "Tour pages", article: "Articles", landing: "Ad landing pages" };
  const sourceRows = bySource
    .map((r) => `<tr><td>${esc(SOURCE_LABELS[r.source] || r.source)}</td><td class="tabular">${r.all_time}</td><td class="tabular">${r.last_30d}</td></tr>`)
    .join("");
  const FLAG_LABELS = {
    bot: "Bots and scripts (crawler user agent, not a browser, no language header)",
    burst: "Bursts (more than 10 clicks from one IP in a minute)",
    repeat: "Repeats (same visitor, same button again within 30 minutes)",
    unknown: "Pages that aren't live",
  };
  const flaggedRows = flagged
    .map((r) => `<tr><td>${esc(FLAG_LABELS[r.flag] || r.flag)}</td><td class="tabular">${r.all_time}</td><td class="tabular">${r.last_30d}</td></tr>`)
    .join("");

  const body = `
    <h1 class="page-title">Analytics</h1>
    <p class="page-sub">Tracks clicks on the "Check Availability" / booking buttons on each Tour Detail page, on ad landing pages and on booking links inside articles — this is the closest signal we have to actual bookings, since FareHarbor and the other platforms don't share conversion data back with us. Bots, bursts and repeat clicks are left out of every number below (see "Filtered out" at the bottom).</p>
    ${dbError ? `<div class="alert alert-error">Database error: ${esc(dbError)}. Run <code>npm run migrate</code> if the "click_logs" table doesn't exist yet.</div>` : ""}

    <div class="stat-grid">
      <div class="stat-card"><div class="stat-number">${totalAllTime}</div><div class="stat-label">Total Clicks (all time)</div></div>
      <div class="stat-card"><div class="stat-number">${total30d}</div><div class="stat-label">Last 30 Days</div></div>
      <div class="stat-card"><div class="stat-number">${total7d}</div><div class="stat-label">Last 7 Days</div></div>
    </div>

    <div class="form-card">
      <h2>Clicks by Platform</h2>
      <table class="data-table">
        <thead><tr><th>Platform</th><th>All Time</th><th>Last 30 Days</th></tr></thead>
        <tbody>${platformRows || `<tr><td colspan="3" style="text-align:center;color:var(--color-text-muted);padding:32px;">No clicks recorded yet.</td></tr>`}</tbody>
      </table>
    </div>

    ${hasQuality ? `<div class="form-card">
      <h2>Clicks by Source</h2>
      <table class="data-table">
        <thead><tr><th>Where the button was</th><th>All Time</th><th>Last 30 Days</th></tr></thead>
        <tbody>${sourceRows || `<tr><td colspan="3" style="text-align:center;color:var(--color-text-muted);padding:32px;">No clicks recorded yet.</td></tr>`}</tbody>
      </table>
      <p class="hint">Landing-page clicks are counted separately only from December 2026; before that they were counted as tour-page clicks.</p>
    </div>` : ""}

    <div class="form-card">
      <h2>Top 20 Tours by Clicks</h2>
      <table class="data-table">
        <thead><tr><th>Tour</th><th>Clicks</th><th>From landing page</th></tr></thead>
        <tbody>${tourRows || `<tr><td colspan="3" style="text-align:center;color:var(--color-text-muted);padding:32px;">No clicks recorded yet.</td></tr>`}</tbody>
      </table>
    </div>

    <div class="form-card">
      <h2>Top 20 Articles by Affiliate-Link Clicks</h2>
      <p class="hint">Booking links pasted inside an article's text (FareHarbor, GetYourGuide, Viator, TripAdvisor).</p>
      <table class="data-table">
        <thead><tr><th>Article</th><th>All Time</th><th>Last 30 Days</th></tr></thead>
        <tbody>${postRows || `<tr><td colspan="3" style="text-align:center;color:var(--color-text-muted);padding:32px;">No article clicks recorded yet.</td></tr>`}</tbody>
      </table>
    </div>

    ${hasQuality ? `<div class="form-card">
      <h2>Filtered out (not counted)</h2>
      <p class="hint">Clicks that were stored but left out of the numbers above. Clicks from before December 2026 have no visitor data, so they were cleaned up by timing alone.</p>
      <table class="data-table">
        <thead><tr><th>Reason</th><th>All Time</th><th>Last 30 Days</th></tr></thead>
        <tbody>${flaggedRows || `<tr><td colspan="3" style="text-align:center;color:var(--color-text-muted);padding:32px;">Nothing filtered out yet.</td></tr>`}</tbody>
      </table>
    </div>` : ""}
  `;

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(layout({ title: "Analytics", activeNav: "analytics", user, body }));
}

module.exports = { showAnalytics };
