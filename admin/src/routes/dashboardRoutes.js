const { query } = require("../db");
const { layout } = require("../render");
const { esc } = require("../utils");

async function showDashboard(req, res, user) {
  let publishedTours = 0, draftTours = 0, publishedPosts = 0, draftPosts = 0;
  let dbError = null;

  try {
    const tourCounts = await query(`SELECT status, count(*)::int AS n FROM tours GROUP BY status`);
    for (const row of tourCounts.rows) {
      if (row.status === "published") publishedTours = row.n;
      if (row.status === "draft") draftTours = row.n;
    }
    const postCounts = await query(`SELECT status, count(*)::int AS n FROM posts GROUP BY status`);
    for (const row of postCounts.rows) {
      if (row.status === "published") publishedPosts = row.n;
      if (row.status === "draft") draftPosts = row.n;
    }
  } catch (err) {
    console.error("[dashboard] query failed:", err.message);
    dbError = err.message;
  }

  const body = `
    <h1 class="page-title">Dashboard</h1>
    <p class="page-sub">What is live on tripreviewall.com right now</p>
    ${dbError ? `<div class="alert alert-error">Database error: ${esc(dbError)}. Check DATABASE_URL and that migrations have run (see SETUP.md).</div>` : ""}

    <div class="stat-grid">
      <div class="stat-card"><div class="stat-number">${publishedTours.toLocaleString("en-US")}</div><div class="stat-label">Published tours</div></div>
      <div class="stat-card"><div class="stat-number">${draftTours}</div><div class="stat-label">Draft tours</div></div>
      <div class="stat-card"><div class="stat-number">${publishedPosts}</div><div class="stat-label">Published posts</div></div>
      <div class="stat-card"><div class="stat-number">${draftPosts}</div><div class="stat-label">Draft posts</div></div>
    </div>

    <div class="form-card">
      <h2>Start something</h2>
      <div class="form-actions">
        <a href="/admin/tours/new" class="btn btn-primary">New tour</a>
        <a href="/admin/posts/new" class="btn btn-secondary">New post</a>
        <a href="/admin/tours" class="btn btn-secondary">View all tours</a>
        <a href="/admin/posts" class="btn btn-secondary">View all posts</a>
      </div>
    </div>

  `;

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(layout({ title: "Dashboard", activeNav: "dashboard", user, body }));
}

module.exports = { showDashboard };
