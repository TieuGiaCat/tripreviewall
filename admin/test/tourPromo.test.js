const { fakeTourRow } = require("./helpers");
const test = require("node:test");
const assert = require("node:assert/strict");
const { toPublicShape } = require("../src/routes/publicApi");
const { renderTourPageHtml } = require("../src/ssr/tourTemplate");
const { activePromo } = require("../src/lib/tourPromo");
const { validateTourJson } = require("../src/lib/tourJson");

const FH = "https://fareharbor.com/embeds/book/maukawarriorsluau/?asn=fhdn&asn-ref=popotours&ref=tripreviewall";

function tourWith(promo) {
  const row = fakeTourRow();
  row.data = { ...(row.data || {}), fareharborRegularLink: FH, promo };
  return toPublicShape(row);
}

test("activePromo drops empty or malformed codes and codes past their last day (HST)", () => {
  assert.equal(activePromo(null), null);
  assert.equal(activePromo({ code: "" }), null);
  assert.equal(activePromo({ code: "BAD CODE" }), null);
  const now = new Date("2027-01-01T05:00:00Z"); // Dec 31, 7 PM in Hawaii
  assert.ok(activePromo({ code: "POPO10", validUntil: "2026-12-31" }, now), "still valid on its last day in Hawaii");
  assert.equal(activePromo({ code: "POPO10", validUntil: "2026-12-30" }, now), null);
  assert.equal(activePromo({ code: "POPO10", offer: "10% off your booking" }).offer, "10% off your booking");
});

test("tour page shows the code in a banner, in the booking card and in the mobile bar", () => {
  const html = renderTourPageHtml(tourWith({ code: "POPO10", offer: "10% off your booking", terms: "", validUntil: null }), [], null);
  assert.match(html, /class="promo-banner"/);
  assert.match(html, /10% off your booking with code <span class="promo-code">POPO10<\/span>/);
  assert.match(html, /FareHarbor checkout/);
  assert.match(html, /class="booking-promo"/);
  assert.match(html, /class="mobile-promo"/);
  assert.equal((html.match(/data-copy-code="POPO10"/g) || []).length, 2);
  assert.ok(html.indexOf('class="promo-banner"') < html.indexOf('class="gallery"'), "banner sits above the photos");
});

test("no promo markup without a code or without a FareHarbor link", () => {
  assert.doesNotMatch(renderTourPageHtml(tourWith(null), [], null), /promo-banner|data-copy-code/);
  const t = tourWith({ code: "POPO10", offer: "10% off" });
  t.fareharborRegularLink = "";
  assert.doesNotMatch(renderTourPageHtml(t, [], null), /promo-banner|data-copy-code/);
});

test("tour JSON accepts data.promo and rejects a bad code or date", () => {
  const base = { schemaVersion: 1, slug: "mauka-warriors-luau", island: "Oahu", data: { name: "Mauka" } };
  const ok = validateTourJson({ ...base, data: { ...base.data, promo: { code: "POPO10", offer: "10% off", terms: "", validUntil: null } } });
  assert.deepEqual(ok.errors, []);
  const bad = validateTourJson({ ...base, data: { ...base.data, promo: { code: "POPO 10", offer: "x", terms: "", validUntil: "31/12/2026" } } });
  assert.equal(bad.errors.length, 2);
});
