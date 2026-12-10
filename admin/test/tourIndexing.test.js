const test = require("node:test");
const assert = require("node:assert");
const { isTourIndexable, MIN_REVIEWS } = require("../src/lib/tourIndexing");
const { pickSimilarTours } = require("../src/ssr/generator");

const row = (slug, count, extra = {}) => ({
  slug,
  data: { content: { confidence: "medium", review: { ratings: [{ platform: "Google", rating: 4.7, count }] } }, ...extra },
});

test("tours with many public reviews are indexed, small ones are not", () => {
  assert.strictEqual(isTourIndexable(row("big", MIN_REVIEWS)), true);
  assert.strictEqual(isTourIndexable(row("small", MIN_REVIEWS - 1)), false);
  assert.strictEqual(isTourIndexable(row("none", 0)), false);
});

test("low-confidence research is never indexed automatically", () => {
  const t = row("thin", 5000);
  t.data.content.confidence = "low";
  assert.strictEqual(isTourIndexable(t), false);
});

test("a manual choice and the Ads list win over the rule", () => {
  assert.strictEqual(isTourIndexable(row("small", 3, { seoIndex: "index" })), true);
  assert.strictEqual(isTourIndexable(row("big", 9000, { seoIndex: "noindex" })), false);
  assert.strictEqual(isTourIndexable(row("mauka-warriors-luau", 0)), true);
});

test("public shape uses reviewCountTotal", () => {
  assert.strictEqual(isTourIndexable({ slug: "x", content: { confidence: "high" }, reviewCountTotal: 800 }), true);
  assert.strictEqual(isTourIndexable({ slug: "x", content: null, reviewCountTotal: 12 }), false);
});

test("similar tours are the next indexable tours in the ring, never the tour itself", () => {
  const tours = ["a", "b", "c", "d", "e", "f", "g", "h"].map((s, i) => ({ slug: s, tourType: "Snorkel", content: {}, reviewCountTotal: i === 2 ? 1 : 1000 }));
  const picked = pickSimilarTours("f", tours).map((t) => t.slug);
  assert.deepStrictEqual(picked, ["g", "h", "a", "b", "d", "e"]);
  assert.ok(!picked.includes("c"), "noindex tour left out");
  assert.strictEqual(pickSimilarTours("c", tours).length, 6, "a noindex tour still links to 6 indexable ones");
});
