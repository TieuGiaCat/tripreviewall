require("./helpers");
const test = require("node:test");
const assert = require("node:assert");
const { validateTourJson, mergeTourData, diffTour } = require("../src/lib/tourJson");
const { parseJson } = require("../src/routes/tourJsonImportRoutes");
const { bodyToTourData } = require("../src/routes/toursRoutes");
const { renderTourPageHtml } = require("../src/ssr/tourTemplate");

const FH = "https://fareharbor.com/embeds/book/op/items/1/?asn=fhdn&asn-ref=popotours&ref=tripreviewall";
const good = () => ({
  schemaVersion: 1, slug: "test-luau", island: "Oahu", priceFrom: 147.34, durationMinutes: 240,
  data: {
    name: "Test Luau", company: "Test Co", tourType: "Luau", durationLabel: "4 hours",
    fareharborRegularLink: FH,
    packages: { show: true, items: [{ name: "Koa", price: 147.34, features: ["Rear seating"], bookingUrl: FH }] },
    ratingDistribution: { star5: 88, star4: 7, star3: 2, star2: 1, star1: 2 },
    content: { overview: { verdictSnippet: "A **show-first** luau." }, faq: [{ q: "Q?", a: "A." }], updatedOn: "November 2026" },
    gallery: ["https://cdn.example.com/a.jpg"],
  },
});

test("valid file passes", () => {
  const r = validateTourJson(good(), { isReservedSlug: () => false });
  assert.deepStrictEqual(r.errors, []);
});

test("unknown fields, status and typos are rejected", () => {
  const d = good(); d.status = "published"; d.data.nmae = "x"; d.data.content.overview.hilights = [];
  const r = validateTourJson(d);
  assert.ok(r.errors.some((e) => /^status: unknown/.test(e)));
  assert.ok(r.errors.some((e) => /data\.nmae: unknown/.test(e)));
  assert.ok(r.errors.some((e) => /overview\.hilights: unknown/.test(e)));
});

test("FareHarbor links without our affiliate IDs are blocked, per package too", () => {
  const d = good();
  d.data.fareharborRegularLink = "https://fareharbor.com/embeds/book/op/items/1/";
  d.data.packages.items[0].bookingUrl = "https://fareharbor.com/embeds/book/op/items/2/";
  const r = validateTourJson(d);
  assert.ok(r.errors.some((e) => /fareharborRegularLink: .*affiliate/.test(e)));
  assert.ok(r.errors.some((e) => /items\[0\]\.bookingUrl: .*affiliate/.test(e)));
});

test("types, ranges, slug, island, internal notes", () => {
  const d = good();
  d.slug = "Bad Slug"; d.island = "Lanai"; d.data.highlights = "one";
  d.data.ratingDistribution.star5 = 50; // sum 62
  d.data.content.overview.verdictSnippet = "Price [NEEDS DATA: price]";
  const r = validateTourJson(d);
  ["slug:", "island:", "data.highlights:", "ratingDistribution: percentages", "internal note"].forEach((m) => assert.ok(r.errors.some((e) => e.includes(m)), m));
});

test("computed fields are ignored with a warning; reserved slug blocked", () => {
  const d = good(); d.data.aggregatedRating = 5; d.data.seo = {};
  const r = validateTourJson(d, { isReservedSlug: (s) => s === "test-luau" });
  assert.ok(r.warnings.some((w) => /aggregatedRating/.test(w)));
  assert.ok(r.errors.some((e) => /reserved/.test(e)));
});

test("merge keeps fields the file leaves out and keeps uploaded images", () => {
  const existing = { name: "Old", editorsPick: true, gallery: ["/uploads/tours/x.webp"], bookingLinks: { viator: { url: "v", show: true } } };
  const m = mergeTourData(existing, { name: "New", bookingLinks: { fareharbor: { show: true } } }, ["/uploads/media/a.webp"]);
  assert.strictEqual(m.name, "New");
  assert.strictEqual(m.editorsPick, true);
  assert.deepStrictEqual(m.gallery, ["/uploads/media/a.webp", "/uploads/tours/x.webp"]);
  assert.deepStrictEqual(m.bookingLinks.viator, { url: "v", show: true });
  assert.ok(Array.isArray(m.variants));
});

test("diff reports status switch, new fields and content sections", () => {
  const before = { status: "published", island: "Oahu", price_from: "139", data: { name: "A", content: { faq: [] } } };
  const after = { status: "draft", island: "Oahu", price_from: 147.34, data: { name: "A", content: { faq: [{ q: "x", a: "y" }] }, tourType: "Luau" } };
  const ch = diffTour(before, after);
  const f = (k) => ch.find((c) => c.field === k);
  assert.strictEqual(f("status").kind, "changed");
  assert.strictEqual(f("price_from").kind, "changed");
  assert.strictEqual(f("tourType").kind, "added");
  assert.ok(f("content.faq"));
  assert.ok(!f("name"));
  assert.ok(diffTour(null, after).length > 0);
});

test("parseJson reports the line of a syntax error", () => {
  assert.match(parseJson('{\n "a": 1,\n}').error, /line/);
  assert.ok(parseJson('﻿{"a":1}').doc);
});

test("admin form keeps a package's booking link", () => {
  const d = bodyToTourData({ name: "T", packageCount: "1", showPackages: "1", pkgName_0: "Koa", pkgPrice_0: "147.34", pkgItems_0: "Rear", pkgUrl_0: FH });
  assert.strictEqual(d.packages.items[0].bookingUrl, FH);
});

test("package cards get their own tracked button only for affiliate links", () => {
  const tour = { slug: "test-luau", title: "Test Luau", company: "Co", island: "Oahu", highlights: [], gallery: [], bookingLinks: {},
    packages: { show: true, items: [
      { name: "Koa", price: 147.34, features: ["Rear"], bookingUrl: FH },
      { name: "Aliʻi", price: 179.14, features: ["Middle"], bookingUrl: "https://fareharbor.com/embeds/book/op/items/2/" },
    ] } };
  const html = renderTourPageHtml(tour, []);
  const ctas = html.match(/package-cta/g) || [];
  assert.strictEqual(ctas.length, 1);
  assert.match(html, /\/api\/track-click\?tour=test-luau&amp;platform=fareharbor/);
});

test("prepare: new tour vs. published tour re-import (DB stubbed)", async () => {
  const db = require("../src/db");
  const orig = db.query;
  const routes = require("../src/routes/tourJsonImportRoutes");
  try {
    db.query = async () => ({ rows: [] });
    const fresh = await routes.prepare(JSON.stringify(good()));
    assert.deepStrictEqual(fresh.errors, []);
    assert.strictEqual(fresh.existing, null);
    assert.strictEqual(fresh.next.status, "draft");
    assert.deepStrictEqual(fresh.toDownload, ["https://cdn.example.com/a.jpg"]);
    assert.ok(fresh.next.data.seo);

    db.query = async () => ({ rows: [{ id: "1", slug: "test-luau", status: "published", island: "Oahu", price_from: "139", duration_minutes: null, updated_at: new Date(), data: { name: "Old", galleryImportSources: { "https://cdn.example.com/a.jpg": "/uploads/media/a.webp" } } }] });
    const re = await routes.prepare(JSON.stringify(good()));
    assert.ok(re.warnings[0].includes("PUBLISHED"));
    assert.deepStrictEqual(re.toDownload, []); // already downloaded earlier
    assert.strictEqual(re.next.data.gallery[0], "/uploads/media/a.webp");
    assert.ok(re.changes.find((c) => c.field === "status"));
  } finally { db.query = orig; }
});
