const { fakeTourRow } = require("./helpers");
const test = require("node:test");
const assert = require("node:assert/strict");
const { toPublicShape } = require("../src/routes/publicApi");
const { renderTourPageHtml } = require("../src/ssr/tourTemplate");
const { fmtPrice } = require("../src/ssr/sharedHtml");

test("fmtPrice keeps whole dollars and pads cents to two digits", () => {
  assert.equal(fmtPrice(149), "149");
  assert.equal(fmtPrice(109.4), "109.40");
  assert.equal(fmtPrice("210.94"), "210.94");
  assert.equal(fmtPrice(1250), "1,250");
});

test("the short version shows book/skip lists and top themes above the tabs", () => {
  const tour = toPublicShape(fakeTourRow());
  tour.content = {
    verdict: { bookIf: ["You love **fire** shows"], skipIf: ["Dinner matters most"] },
    review: {
      praise: [{ title: "Fire-knife finale", count: "most reviews" }],
      complaints: [{ title: "Cold buffet", count: "77 of 156 low-rated reviews" }],
    },
  };
  const html = renderTourPageHtml(tour, [], null);
  const glance = html.indexOf('class="glance"');
  assert.ok(glance > 0, "glance block rendered");
  assert.ok(glance < html.indexOf('class="content-tabs"'), "glance sits above the tabs");
  assert.match(html, /Book it if/);
  assert.match(html, /You love <strong>fire<\/strong> shows/);
  assert.match(html, /Skip it if/);
  assert.match(html, /Cold buffet/);
  assert.match(html, /data-tab-link="tab-review"/);
});

test("no short version when the tour has nothing to summarise", () => {
  const tour = toPublicShape(fakeTourRow());
  tour.content = {};
  tour.verdict = {};
  assert.doesNotMatch(renderTourPageHtml(tour, [], null), /class="glance"/);
});
