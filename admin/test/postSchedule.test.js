require("./helpers");
const test = require("node:test");
const assert = require("node:assert");
const db = require("../src/db");
const schedule = require("../src/lib/postSchedule");
const mcp = require("../src/routes/mcpRoute");
const generator = require("../src/ssr/generator");
const { nextPublishedAt } = require("../src/routes/blogRoutes");

const rpc = (method, params, id = 1) => ({ jsonrpc: "2.0", id, method, params });

test("Hawaii time helpers (UTC-10, no daylight saving)", () => {
  const d = schedule.parseHstLocal("2026-12-17T07:00");
  assert.strictEqual(d.toISOString(), "2026-12-17T17:00:00.000Z");
  assert.strictEqual(schedule.toHstLocalInput(d), "2026-12-17T07:00");
  assert.strictEqual(schedule.hstDayKey(new Date("2026-12-18T09:59:00Z")), "2026-12-17"); // 11:59 PM HST
  assert.strictEqual(schedule.hstDayKey(new Date("2026-12-18T10:00:00Z")), "2026-12-18");
  assert.match(schedule.formatHst(d), /Dec 17, 2026.*7:00\s?AM HST/);
  assert.strictEqual(schedule.parseHstLocal("tomorrow"), null);
  // Summer: still UTC-10
  assert.strictEqual(schedule.parseHstLocal("2027-07-01T07:00").toISOString(), "2027-07-01T17:00:00.000Z");
});

test("nextFreeSlot: today's slot if still ahead, else the first day with no post", () => {
  delete process.env.BLOG_PUBLISH_TIME;
  const morning = new Date("2026-12-16T15:00:00Z"); // 5 AM HST
  assert.strictEqual(schedule.nextFreeSlot(new Set(), morning).toISOString(), "2026-12-16T17:00:00.000Z");
  const afternoon = new Date("2026-12-16T23:00:00Z"); // 1 PM HST
  assert.strictEqual(schedule.nextFreeSlot(new Set(), afternoon).toISOString(), "2026-12-17T17:00:00.000Z");
  const taken = new Set(["2026-12-16", "2026-12-17", "2026-12-19"]);
  assert.strictEqual(schedule.nextFreeSlot(taken, morning).toISOString(), "2026-12-18T17:00:00.000Z");
  process.env.BLOG_PUBLISH_TIME = "18:30";
  assert.strictEqual(schedule.nextFreeSlot(new Set(), afternoon).toISOString(), "2026-12-17T04:30:00.000Z");
  delete process.env.BLOG_PUBLISH_TIME;
});

test("parsePublishAt accepts next, offset times and Hawaii local times", () => {
  assert.deepStrictEqual(schedule.parsePublishAt("next"), { next: true });
  assert.strictEqual(schedule.parsePublishAt("2026-12-20T17:00:00Z").date.toISOString(), "2026-12-20T17:00:00.000Z");
  assert.strictEqual(schedule.parsePublishAt("2026-12-20T07:00:00-10:00").date.toISOString(), "2026-12-20T17:00:00.000Z");
  assert.strictEqual(schedule.parsePublishAt("2026-12-20T07:00").date.toISOString(), "2026-12-20T17:00:00.000Z");
  assert.strictEqual(schedule.parsePublishAt("soon"), null);
  assert.strictEqual(schedule.parsePublishAt(""), null);
});

test("publishDuePosts claims due posts in one UPDATE and rebuilds their pages", async () => {
  const origQuery = db.query, origGen = generator.generatePostFile, origList = generator.regenerateListingPages;
  const seen = []; const built = []; let listings = 0;
  db.query = async (sql) => {
    seen.push(sql);
    if (/UPDATE posts SET status = 'published'/.test(sql)) {
      return { rows: [{ slug: "best-time-to-visit-hawaii", status: "published", published_at: new Date("2026-12-17T17:00:00Z"), data: { title: "Best time" } }] };
    }
    return { rows: [] };
  };
  generator.generatePostFile = async (row) => { built.push(row.slug); };
  generator.regenerateListingPages = async () => { listings++; };
  try {
    const slugs = await schedule.publishDuePosts();
    assert.deepStrictEqual(slugs, ["best-time-to-visit-hawaii"]);
    assert.deepStrictEqual(built, ["best-time-to-visit-hawaii"]);
    assert.strictEqual(listings, 1);
    assert.match(seen[0], /WHERE status = 'scheduled' AND published_at <= now\(\)/);
    // Nothing due: no page work at all.
    db.query = async () => ({ rows: [] }); built.length = 0; listings = 0;
    assert.deepStrictEqual(await schedule.publishDuePosts(), []);
    assert.strictEqual(listings, 0);
  } finally { db.query = origQuery; generator.generatePostFile = origGen; generator.regenerateListingPages = origList; }
});

test("nextPublishedAt keeps first-publish dates and resets scheduled times", () => {
  const now = new Date("2026-12-16T12:00:00Z"), planned = new Date("2026-12-20T17:00:00Z"), old = new Date("2026-11-01T00:00:00Z");
  assert.strictEqual(nextPublishedAt({ status: "draft", published_at: null }, "scheduled", planned, now), planned);
  assert.strictEqual(nextPublishedAt({ status: "scheduled", published_at: planned }, "published", null, now), now); // published early
  assert.strictEqual(nextPublishedAt({ status: "published", published_at: old }, "published", null, now), old);
  assert.strictEqual(nextPublishedAt({ status: "scheduled", published_at: planned }, "draft", null, now), null);
  assert.strictEqual(nextPublishedAt({ status: "draft", published_at: old }, "draft", null, now), old);
});

test("MCP: set_post_status scheduled with next picks a free day; past times and publish+publish_at are refused", async () => {
  const orig = db.query; const writes = [];
  const tomorrow = new Date(Date.now() + 36 * 3600 * 1000);
  db.query = async (sql, params) => {
    if (/SELECT id, status, data FROM posts WHERE slug/.test(sql)) return { rows: [{ id: "p1", status: "draft", data: { title: "Maui guide" } }] };
    if (/SELECT id, published_at FROM posts/.test(sql)) return { rows: [] };
    if (/UPDATE posts SET status = 'scheduled'/.test(sql)) { writes.push(params); return { rows: [] }; }
    return { rows: [] };
  };
  try {
    const r = await mcp.handleMessage(rpc("tools/call", { name: "set_post_status", arguments: { slug: "things-to-do-in-maui", status: "scheduled" } }));
    assert.strictEqual(r.result.isError, false, r.result.content[0].text);
    const out = r.result.structuredContent;
    assert.strictEqual(out.status, "scheduled");
    assert.ok(new Date(out.scheduledFor) > new Date());
    assert.match(out.scheduledForHawaii, /HST$/);
    assert.strictEqual(writes.length, 1);

    const past = await mcp.handleMessage(rpc("tools/call", { name: "set_post_status", arguments: { slug: "x", status: "scheduled", publish_at: "2020-01-01T07:00" } }));
    assert.strictEqual(past.result.isError, true);
    assert.match(past.result.content[0].text, /already passed/);

    const bad = await mcp.handleMessage(rpc("tools/call", { name: "set_post_status", arguments: { slug: "x", status: "scheduled", publish_at: "someday" } }));
    assert.match(bad.result.content[0].text, /isn't a time/);

    const both = await mcp.handleMessage(rpc("tools/call", { name: "create_post", arguments: { title: "T", body_html: "<p>x</p>", publish: true, publish_at: tomorrow.toISOString() } }));
    assert.strictEqual(both.result.isError, true);
    assert.match(both.result.content[0].text, /not both/);
  } finally { db.query = orig; }
});

test("MCP: get_publishing_schedule lists the queue and the next free day", async () => {
  const orig = db.query;
  const planned = new Date(Date.now() + 24 * 3600 * 1000);
  db.query = async (sql) => {
    if (/WHERE status = 'scheduled' ORDER BY/.test(sql)) return { rows: [{ id: "p1", slug: "a", title: "A", published_at: planned }] };
    if (/SELECT id, published_at FROM posts/.test(sql)) return { rows: [{ id: "p1", published_at: planned }] };
    return { rows: [] };
  };
  try {
    const r = await mcp.handleMessage(rpc("tools/call", { name: "get_publishing_schedule", arguments: {} }));
    const out = r.result.structuredContent;
    assert.strictEqual(out.scheduled.length, 1);
    assert.strictEqual(out.scheduled[0].scheduledFor, planned.toISOString());
    assert.notStrictEqual(schedule.hstDayKey(out.nextFreeSlot), schedule.hstDayKey(planned));
  } finally { db.query = orig; }
});
