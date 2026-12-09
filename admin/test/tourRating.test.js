const test = require("node:test");
const assert = require("node:assert");
const r = require("../src/lib/tourRating");
const { toPublicShape } = require("../src/routes/publicApi");

const STAND_IN = { aggregatedRating: 4.5, reviewCountTotal: 250, ratingDistribution: { star5: 70, star4: 20, star3: 6, star2: 3, star1: 1 } };

test("the 4.5/250 stand-in is never shown", () => {
  const t = toPublicShape({ slug: "x", data: { ...STAND_IN, ratingsBySource: {} } });
  assert.strictEqual(t.aggregatedRating, null);
  assert.strictEqual(t.reviewCountTotal, null);
  assert.strictEqual(t.ratingScore, -1);
  assert.deepStrictEqual(t.ratingDistribution, { star5: 0, star4: 0, star3: 0, star2: 0, star1: 0 });
});

test("researched ratings: the platform with the most reviews, named, counts not summed", () => {
  const d = { ...STAND_IN, content: { review: { ratings: [
    { platform: "Google", rating: 4.6, count: 300 },
    { platform: "TripAdvisor", rating: 4.84, count: 1200 },
    { platform: "Other", rating: 5, count: null, sourceUrl: "https://www.greetwell.com/us/direct/x" },
  ] } } };
  const s = r.ratingSummary(d);
  assert.deepStrictEqual(s, { rating: 4.8, count: 1200, source: "TripAdvisor", sources: 3 });
  assert.strictEqual(r.ratingCountLabel(s), "1,200 on TripAdvisor");
  assert.strictEqual(r.ratingSources(d)[2].name, "Greetwell");
});

test("a platform without a review count, and the operator's own site", () => {
  const d = { ...STAND_IN, content: { contact: { website: "https://kaimanatours.com/tours/x" }, review: { ratings: [
    { platform: "Other", rating: 4.9, count: null, sourceUrl: "https://www.kaimanatours.com/reviews" },
  ] } } };
  const s = r.ratingSummary(d);
  assert.strictEqual(s.rating, 4.9);
  assert.strictEqual(s.count, null);
  assert.strictEqual(r.ratingCountLabel(s), "on the operator's website");
});

test("ratings entered in Admin tab 2 keep their stored aggregate", () => {
  const d = { aggregatedRating: 4.7, reviewCountTotal: 3100, ratingsBySource: { tripadvisor: { avg: 4.7, count: 2000 }, viator: { avg: 4.8, count: 1100 } } };
  assert.deepStrictEqual(r.ratingSummary(d), { rating: 4.7, count: 3100, source: "", sources: 2 });
});

test("Top Rated score: many reviews beat a few perfect ones; unrated last", () => {
  const big = r.ratingScore({ rating: 4.8, count: 3000 });
  const few = r.ratingScore({ rating: 5, count: 6 });
  assert.ok(big > few);
  assert.strictEqual(r.ratingScore({ rating: null }), -1);
});

test("10-point scores become 5-point, and the link's site wins over a wrong label", () => {
  const d = { content: { review: { ratings: [{ platform: "Viator", rating: 9.8, count: 1221, sourceUrl: "https://www.travelocity.com/things-to-do/x" }] } } };
  const s = r.ratingSources(d)[0];
  assert.strictEqual(s.name, "Travelocity");
  assert.strictEqual(s.avg, 4.9);
  assert.strictEqual(s.outOf10, 9.8);
});
