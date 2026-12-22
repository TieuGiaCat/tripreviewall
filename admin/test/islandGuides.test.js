const { fakeTourRow } = require("./helpers");
const test = require("node:test");
const assert = require("node:assert/strict");
const { postIsland, pickGuidesForTour, MAX_GUIDES } = require("../src/lib/islandGuides");
const { brandedTitle } = require("../src/ssr/sharedHtml");
const { renderTourPageHtml } = require("../src/ssr/tourTemplate");
const { renderIslandPageHtml } = require("../src/ssr/listingTemplates");
const { toPublicShape, toPostPublicShape } = require("../src/routes/publicApi");

const post = (slug, category, topic = null) => toPostPublicShape({ slug, category, island_tag: topic, data: { title: `Title of ${slug}` } });
const posts = [
  post("things-to-do-in-oahu", "Oahu"), // published without a topic
  post("things-to-do-in-honolulu", "Oahu", "Oahu"),
  post("visiting-pearl-harbor", "Oahu", "Oahu"),
  post("things-to-do-in-maui", "Maui", "Maui"),
  post("things-to-do-in-hilo", "Big - Island", "Big Island"),
  post("hawaiian-luau-guide", "Culture"),
  post("how-much-does-a-trip-to-hawaii-cost", "Hawaii"),
];

test("an article's island: topic first, then category in any spelling", () => {
  assert.equal(postIsland(posts[0]), "Oahu");
  assert.equal(postIsland(post("x", "Big - Island")), "Big Island");
  assert.equal(postIsland(post("x", "Oahu", "Maui")), "Maui");
  assert.equal(postIsland(posts[5]), null);
});

test("guides: matching subject first, own island next, never another island", () => {
  const picked = pickGuidesForTour({ slug: "queens-waikiki-luau", title: "Queens Waikiki Luau", island: "Oahu" }, posts).map((p) => p.slug);
  assert.equal(picked[0], "hawaiian-luau-guide");
  assert.equal(picked[picked.length - 1], "how-much-does-a-trip-to-hawaii-cost");
  assert.ok(!picked.some((s) => /maui|hilo/.test(s)));
  assert.equal(pickGuidesForTour({ slug: "a-pearl-harbor-tour", title: "Pearl Harbor", island: "Oahu" }, posts)[0].slug, "visiting-pearl-harbor");
});

test("guides: capped, stable, and every article gets links from some tour", () => {
  const many = Array.from({ length: 20 }, (_, i) => post(`article-${String.fromCharCode(97 + i)}`, "Oahu", "Oahu"));
  const tours = Array.from({ length: 130 }, (_, i) => ({ slug: `tour-${i}`, title: "Sail", island: "Oahu" }));
  const seen = new Set();
  for (const t of tours) {
    const g = pickGuidesForTour(t, many);
    assert.equal(g.length, MAX_GUIDES);
    assert.deepEqual(g, pickGuidesForTour(t, [...many].reverse()));
    g.forEach((p) => seen.add(p.slug));
  }
  assert.equal(seen.size, 20);
  assert.deepEqual(pickGuidesForTour(tours[0], []), []);
});

test("tour page prints the guide links, and no empty section without guides", () => {
  const tour = toPublicShape(fakeTourRow());
  assert.match(renderTourPageHtml(tour, [], null, [posts[3]]), /<li><a href="\/blog\/things-to-do-in-maui">Title of things-to-do-in-maui<\/a><\/li>/);
  assert.doesNotMatch(renderTourPageHtml(tour, []), /tour-guide-links/);
});

test("island page lists articles that only have the island as category", () => {
  const html = renderIslandPageHtml("oahu", [], posts, null);
  assert.match(html, /href="\/blog\/things-to-do-in-oahu"/);
  assert.doesNotMatch(html, /href="\/blog\/things-to-do-in-maui"/);
  assert.match(html, /<h1>Oahu tours<\/h1>/);
});

test("the brand is left off titles Google would cut", () => {
  assert.equal(brandedTitle("Short title"), "Short title | Tripreviewall");
  assert.equal(brandedTitle("Things to Do in Honolulu: 30 Experiences Ranked and Rated Honestly"), "Things to Do in Honolulu: 30 Experiences Ranked and Rated Honestly");
  assert.equal(brandedTitle("Mauka | TripReviewAll"), "Mauka | TripReviewAll");
});
