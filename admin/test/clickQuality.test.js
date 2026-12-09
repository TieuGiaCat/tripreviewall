require("./helpers");
const test = require("node:test");
const assert = require("node:assert");
const db = require("../src/db");
const clicks = require("../src/routes/clickTrackingRoute");

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
let ipSeq = 0;
function req({ ua = CHROME, lang = "en-US,en;q=0.9", ip } = {}) {
  const headers = { "user-agent": ua };
  if (lang) headers["accept-language"] = lang;
  return { headers, socket: { remoteAddress: ip || `203.0.113.${++ipSeq}` } };
}
function stubDb(seen = []) {
  db.query = async (sql, params) => {
    seen.push({ sql, params });
    if (/FROM tours WHERE status/.test(sql)) return { rows: [{ slug: "mauka-warriors-luau" }] };
    if (/FROM posts WHERE status/.test(sql)) return { rows: [{ slug: "things-to-do-in-kauai" }] };
    return { rows: [] };
  };
  return seen;
}
const url = (q) => new URL(`https://tripreviewall.com/api/log-click?${q}`);
const fakeRes = () => ({ status: 0, writeHead(s) { this.status = s; }, end() {} });

test("bots, non-browsers and missing Accept-Language are flagged as bot", async () => {
  const orig = db.query; stubDb(); clicks._reset();
  try {
    const t = { source: "tour", slug: "mauka-warriors-luau", platform: "fareharbor" };
    assert.strictEqual((await clicks.classifyClick(req(), t)).flag, null);
    for (const ua of ["", "Googlebot/2.1", "python-requests/2.31", "Mozilla/5.0 HeadlessChrome/120", "axios/1.6", "Mozilla/5.0 (compatible; AhrefsBot/7.0)", "Dalvik/2.1.0 (Linux; U; Android 14)"]) {
      assert.strictEqual((await clicks.classifyClick(req({ ua }), t)).flag, "bot", ua);
    }
    assert.strictEqual((await clicks.classifyClick(req({ lang: null }), t)).flag, "bot");
  } finally { db.query = orig; }
});

test("same visitor + same button within 30 minutes is a repeat; a different button is not", async () => {
  const orig = db.query; stubDb(); clicks._reset();
  try {
    const r = req({ ip: "198.51.100.7" });
    const t = { source: "tour", slug: "mauka-warriors-luau", platform: "fareharbor" };
    const first = await clicks.classifyClick(r, t);
    assert.strictEqual(first.flag, null);
    assert.match(first.visitor, /^[0-9a-f]{16}$/);
    assert.ok(!first.visitor.includes("198.51"), "no raw IP stored");
    assert.strictEqual((await clicks.classifyClick(r, t)).flag, "repeat");
    assert.strictEqual((await clicks.classifyClick(r, { ...t, source: "landing" })).flag, null);
    assert.strictEqual((await clicks.classifyClick(r, { ...t, platform: "viator" })).flag, null);
  } finally { db.query = orig; }
});

test("more than 10 clicks from one IP in a minute is a burst; unknown pages are flagged", async () => {
  const orig = db.query; stubDb(); clicks._reset();
  try {
    const r = req({ ip: "198.51.100.9" });
    const flags = [];
    for (let i = 0; i < 12; i++) flags.push((await clicks.classifyClick(r, { source: "tour", slug: "mauka-warriors-luau", platform: ["fareharbor", "viator", "tripadvisor", "getyourguide"][i % 4] })).flag);
    assert.strictEqual(flags.filter((f) => f === "burst").length, 2);
    assert.strictEqual((await clicks.classifyClick(req(), { source: "tour", slug: "no-such-tour", platform: "fareharbor" })).flag, "unknown");
    assert.strictEqual((await clicks.classifyClick(req(), { source: "article", slug: "things-to-do-in-kauai", platform: "viator" })).flag, null);
    assert.strictEqual((await clicks.classifyClick(req(), { source: "landing", slug: "mauka-warriors-luau", platform: "fareharbor" })).flag, null);
  } finally { db.query = orig; }
});

test("log-click stores source, visitor and flag; src=landing marks landing-page clicks", async () => {
  const orig = db.query; const seen = stubDb(); clicks._reset();
  try {
    const res = fakeRes();
    await clicks.logClick(req(), res, url("tour=mauka-warriors-luau&platform=fareharbor&src=landing"));
    assert.strictEqual(res.status, 204);
    await clicks.logClick(req(), fakeRes(), url("post=things-to-do-in-kauai&platform=viator"));
    await clicks.logClick(req({ ua: "Googlebot" }), fakeRes(), url("tour=mauka-warriors-luau&platform=fareharbor"));
    const inserts = seen.filter((q) => /INSERT INTO click_logs/.test(q.sql));
    assert.strictEqual(inserts.length, 3);
    assert.match(inserts[0].sql, /tour_slug, platform, source, visitor, flag/);
    assert.deepStrictEqual([inserts[0].params[0], inserts[0].params[2], inserts[0].params[4]], ["mauka-warriors-luau", "landing", null]);
    assert.match(inserts[1].sql, /post_slug/);
    assert.deepStrictEqual([inserts[1].params[2], inserts[1].params[4]], ["article", null]);
    assert.deepStrictEqual([inserts[2].params[2], inserts[2].params[4]], ["tour", "bot"]);
  } finally { db.query = orig; }
});

test("before migration 005, only real clicks are inserted the old way", async () => {
  const orig = db.query; const seen = []; clicks._reset();
  db.query = async (sql, params) => {
    seen.push({ sql, params });
    if (/FROM tours WHERE status/.test(sql)) return { rows: [{ slug: "mauka-warriors-luau" }] };
    if (/source, visitor, flag/.test(sql)) { const e = new Error('column "source" does not exist'); e.code = "42703"; throw e; }
    return { rows: [] };
  };
  try {
    await clicks.logClick(req(), fakeRes(), url("tour=mauka-warriors-luau&platform=fareharbor"));
    await clicks.logClick(req({ ua: "curl/8" }), fakeRes(), url("tour=mauka-warriors-luau&platform=fareharbor"));
    const old = seen.filter((q) => /INSERT INTO click_logs \(tour_slug, platform\) VALUES/.test(q.sql));
    assert.strictEqual(old.length, 1);
  } finally { db.query = orig; }
});

test("track-click always redirects, even for bots", async () => {
  const orig = db.query; stubDb(); clicks._reset();
  try {
    let loc = null; const res = { writeHead(s, h) { this.status = s; loc = h && h.Location; }, end() {} };
    const dest = "https://fareharbor.com/embeds/book/x/items/1/";
    await clicks.trackClick(req({ ua: "Googlebot" }), res, new URL(`https://tripreviewall.com/api/track-click?tour=mauka-warriors-luau&platform=fareharbor&url=${encodeURIComponent(dest)}`));
    assert.strictEqual(res.status, 302);
    assert.strictEqual(loc, dest);
  } finally { db.query = orig; }
});
