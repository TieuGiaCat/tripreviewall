require("./helpers");
const test = require("node:test");
const assert = require("node:assert");
const db = require("../src/db");
const upload = require("../src/upload");
const mcp = require("../src/routes/mcpRoute");

const rpc = (name, args) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const call = async (name, args) => (await mcp.handleMessage(rpc(name, args))).result;

test("affiliate_click_stats counts real clicks only by default and reports what was filtered", async () => {
  const orig = db.query; const seen = [];
  db.query = async (sql, params) => {
    seen.push({ sql, params });
    if (/GROUP BY flag/.test(sql)) return { rows: [{ flag: "bot", n: 40 }, { flag: "repeat", n: 7 }] };
    if (/COUNT\(DISTINCT visitor\)::int AS v/.test(sql)) return { rows: [{ n: 12, v: 9 }] };
    return { rows: [{ source: "landing", clicks: 5, unique_visitors: 4 }] };
  };
  try {
    const r = await call("affiliate_click_stats", { group_by: "source", source: "landing" });
    assert.strictEqual(r.isError, false);
    const out = r.structuredContent;
    assert.strictEqual(out.totalClicks, 12);
    assert.strictEqual(out.uniqueVisitors, 9);
    assert.deepStrictEqual(out.filteredOut, { bot: 40, repeat: 7 });
    assert.strictEqual(out.countsFlagged, false);
    assert.match(seen[0].sql, /flag IS NULL/);
    assert.ok(seen[0].params.includes("landing"));

    seen.length = 0;
    await call("affiliate_click_stats", { include_flagged: true });
    assert.ok(!/flag IS NULL/.test(seen[0].sql));
    seen.length = 0;
    await call("affiliate_click_stats", { group_by: "flag" });
    assert.match(seen[0].sql, /coalesce\(flag, 'counted'\)/);
    assert.ok(!/flag IS NULL/.test(seen[0].sql));
  } finally { db.query = orig; }
});

test("add_image_from_url: media_only saves and returns the site URL", async () => {
  const origQ = db.query, origF = upload.fetchAndConvertToWebp; const fetched = [];
  db.query = async () => ({ rows: [] });
  upload.fetchAndConvertToWebp = async (url, name) => { fetched.push([url, name]); return "/uploads/media/luau-1.webp"; };
  try {
    const r = await call("add_image_from_url", { image_url: "https://example.com/a.jpg", name: "luau" });
    assert.strictEqual(r.isError, false);
    assert.strictEqual(r.structuredContent.siteUrl, "/uploads/media/luau-1.webp");
    assert.strictEqual(r.structuredContent.absoluteUrl, "https://tripreviewall.com/uploads/media/luau-1.webp");
    assert.deepStrictEqual(fetched, [["https://example.com/a.jpg", "luau"]]);
    const bad = await call("add_image_from_url", { image_url: "http://example.com/a.jpg" });
    assert.strictEqual(bad.isError, true);
    const noSlug = await call("add_image_from_url", { image_url: "https://example.com/a.jpg", target: "tour_gallery" });
    assert.strictEqual(noSlug.isError, true);
  } finally { db.query = origQ; upload.fetchAndConvertToWebp = origF; }
});

test("add_image_from_url: tour_gallery adds to a draft tour, start = main photo, no double download", async () => {
  const origQ = db.query, origF = upload.fetchAndConvertToWebp; const updates = []; let downloads = 0;
  const row = { id: "t1", slug: "mauka-warriors-luau", status: "draft", island: "Oahu", price_from: 147, updated_at: new Date("2026-12-01T00:00:00Z"),
    data: { name: "Mauka", gallery: ["/uploads/tours/a.webp"], galleryImportSources: { "https://x.com/old.jpg": "/uploads/tours/a.webp" } } };
  db.query = async (sql, params) => {
    if (/^SELECT .* FROM tours WHERE slug/.test(sql.trim())) return { rows: [row] };
    if (/^UPDATE tours/.test(sql.trim())) { updates.push(JSON.parse(params[0])); return { rows: [] }; }
    return { rows: [] };
  };
  upload.fetchAndConvertToWebp = async () => { downloads++; return "/uploads/media/new.webp"; };
  try {
    const stale = await call("add_image_from_url", { image_url: "https://x.com/new.jpg", target: "tour_gallery", slug: "mauka-warriors-luau", expected_updated_at: "2025-01-01T00:00:00.000Z" });
    assert.strictEqual(stale.isError, true);
    assert.strictEqual(downloads, 0);

    const r = await call("add_image_from_url", { image_url: "https://x.com/new.jpg", target: "tour_gallery", slug: "mauka-warriors-luau", position: "start", expected_updated_at: "2026-12-01T00:00:00.000Z" });
    assert.strictEqual(r.isError, false, JSON.stringify(r));
    assert.deepStrictEqual(r.structuredContent.gallery, ["/uploads/media/new.webp", "/uploads/tours/a.webp"]);
    assert.strictEqual(r.structuredContent.live, false);
    assert.strictEqual(updates[0].galleryImportSources["https://x.com/new.jpg"], "/uploads/media/new.webp");

    const again = await call("add_image_from_url", { image_url: "https://x.com/old.jpg", target: "tour_gallery", slug: "mauka-warriors-luau" });
    assert.strictEqual(again.structuredContent.added, false);
    assert.strictEqual(downloads, 1);

    const missing = await (async () => { db.query = async () => ({ rows: [] }); return call("add_image_from_url", { image_url: "https://x.com/z.jpg", target: "post_featured", slug: "nope" }); })();
    assert.strictEqual(missing.isError, true);
  } finally { db.query = origQ; upload.fetchAndConvertToWebp = origF; }
});

test("add_image_from_url: a failed download changes nothing", async () => {
  const origQ = db.query, origF = upload.fetchAndConvertToWebp; const writes = [];
  db.query = async (sql) => { if (/UPDATE/.test(sql)) writes.push(sql); return { rows: [{ id: "p1", slug: "kauai", status: "draft", updated_at: new Date(), data: { title: "Kauai" } }] }; };
  upload.fetchAndConvertToWebp = async () => { throw new Error("That URL didn't return an image."); };
  try {
    const r = await call("add_image_from_url", { image_url: "https://x.com/page.html", target: "post_featured", slug: "kauai" });
    assert.strictEqual(r.isError, true);
    assert.strictEqual(writes.length, 0);
  } finally { db.query = origQ; upload.fetchAndConvertToWebp = origF; }
});
