const { fakeTourRow, findInlineCode } = require("./helpers");
const test = require("node:test");
const assert = require("node:assert/strict");
const { toPublicShape } = require("../src/routes/publicApi");
const { renderTourPageHtml } = require("../src/ssr/tourTemplate");
const { renderOperatorPageHtml, renderOperatorsHubHtml } = require("../src/ssr/operatorTemplate");
const ops = require("../src/lib/operators");
const { operatorContextFor } = require("../src/ssr/generator");

function opDoc(over = {}) {
  return {
    schemaVersion: 1,
    slug: "test-co",
    data: {
      name: "Test Co", aliases: ["TestCo Charters"], pageType: "company", island: "Maui", city: "Lahaina",
      tagline: "Boat tours.", intro: "First paragraph.\n\nSecond </script> paragraph.",
      facts: [{ label: "Boats", value: "Two" }],
      ratings: [{ platform: "Google", rating: 4.9, count: 1234, asOf: "October 2026", sourceUrl: "https://example.com" }],
      review: { methodology: "We read 10 reviews.", praise: [{ title: "Crew", count: "5 of 10", summary: "Nice.", example: "" }], complaints: [{ title: "Seasick", count: "3 of 10", note: "outside operator's control", recency: "2024", summary: "Rough.", example: "", operatorResponse: "" }] },
      tours: [{ slug: "test-snorkel-tour", bestFor: "Snorkelers", compare: { boat: "Big cat" } }, { slug: "test-sunset", bestFor: "Couples", compare: { boat: "Small cat" } }],
      compareColumns: [{ key: "boat", label: "Boat" }],
      chooser: [{ if: "You want to snorkel", tourSlug: "test-snorkel-tour" }],
      policies: { cancellation: "24 hours.", checkIn: "", ages: "5+", weather: "" },
      faq: [{ q: "Is it good?", a: "Yes." }],
      contact: { website: "https://example.com", phone: "808", email: "a@b.c", address: "1 Harbor Rd" },
      sources: [{ url: "https://example.com", what: "operator site", fetchedOn: "2026-10-01" }],
      seo: { metaTitle: null, metaDescription: null, focusKeyphrase: "test co reviews", index: null },
      marketing: { brandKeywords: ["test co"], fareharborShortname: "test", landingPath: "", adsCampaigns: [], notes: "TODO later" },
      updatedOn: "December 2026", confidence: "medium",
      ...over,
    },
  };
}

const tourA = toPublicShape(fakeTourRow());
const tourB = toPublicShape(fakeTourRow({ name: "Sunset sail", company: "TestCo Charters" }));
tourB.slug = "test-sunset";
const other = toPublicShape(fakeTourRow({ name: "Other", company: "Someone Else" }));
other.slug = "other-tour";

test("a valid operator JSON passes; placeholders in marketing notes are allowed", () => {
  const r = ops.validateOperatorJson(opDoc());
  assert.deepEqual(r.errors, []);
});

test("operator JSON validation catches typos, bad types, page type and placeholders", () => {
  const bad = opDoc({ pageTyp: "company", pageType: "boat", ratings: [{ platform: "Google", rating: 9.2, count: 10, asOf: "", sourceUrl: "" }], intro: "[NEEDS DATA] intro" });
  bad.status = "published";
  const r = ops.validateOperatorJson(bad);
  const all = r.errors.join("\n");
  assert.match(all, /status: unknown top-level/);
  assert.match(all, /pageTyp: unknown field/);
  assert.match(all, /pageType: required, one of/);
  assert.match(all, /rating: must be 0–5/);
  assert.match(all, /data\.intro: contains a placeholder/);
  assert.match(ops.validateOperatorJson(opDoc({ seo: { index: "yes" } })).errors.join("\n"), /seo\.index/);
  assert.match(ops.validateOperatorJson(opDoc({ tours: [{ slug: "x", nope: 1 }] })).errors.join("\n"), /tours\[0\]\.nope/);
});

test("tours join by company name, alias, or explicit operatorSlug", () => {
  const op = ops.normalizeOperator({ slug: "test-co", status: "published", data: opDoc().data });
  assert.equal(ops.operatorForTour(tourA, [op]).slug, "test-co");
  assert.equal(ops.operatorForTour(tourB, [op]).slug, "test-co");
  assert.equal(ops.operatorForTour(other, [op]), null);
  assert.equal(ops.operatorForTour({ ...other, operatorSlug: "test-co" }, [op]).slug, "test-co");
  assert.deepEqual(ops.toursForOperator(op, [other, tourB, tourA], [op]).map((t) => t.slug), ["test-snorkel-tour", "test-sunset"]);
});

test("indexing: company page needs 2 tours unless seo.index says otherwise; show type has no page", () => {
  const op = ops.normalizeOperator({ slug: "test-co", status: "published", data: opDoc().data });
  assert.equal(ops.isOperatorIndexable(op, 2), true);
  assert.equal(ops.isOperatorIndexable(op, 1), false);
  assert.equal(ops.isOperatorIndexable({ ...op, seo: { index: true } }, 1), true);
  assert.equal(ops.isOperatorIndexable({ ...op, status: "draft" }, 5), false);
  assert.equal(ops.isOperatorIndexable({ ...op, pageType: "show" }, 5), false);
});

test("operator page: compare table, chooser, company-wide ratings, no inline code, valid JSON-LD", () => {
  const op = ops.normalizeOperator({ slug: "test-co", status: "published", data: opDoc().data });
  const html = renderOperatorPageHtml(op, [tourA, tourB], { indexable: true });
  assert.deepEqual(findInlineCode(html), []);
  assert.match(html, /<h1 class="detail-h1">Test Co reviews<\/h1>/);
  assert.match(html, /Compare the 2 Test Co tours/);
  assert.match(html, /<th scope="col">Boat<\/th>/);
  assert.match(html, /Which Test Co tour should you book/);
  assert.match(html, /Company-wide scores/);
  assert.match(html, /src=operator/);
  assert.doesNotMatch(html, /noindex/);
  assert.doesNotMatch(html, /Second <\/script>/);
  assert.doesNotMatch(html, /TODO later/, "marketing data is never rendered");
  assert.doesNotMatch(html, /Phone:/, "phone stays gated like on tour pages");
  // tour A shows 4.6 (1,234) = the operator's Google count → company-wide, not repeated per tour
  assert.doesNotMatch(html, /<th scope="col">Tour rating<\/th>/);
  const blocks = html.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g);
  const types = blocks.map((b) => JSON.parse(b.replace(/^<script[^>]*>|<\/script>$/g, ""))["@type"]);
  assert.deepEqual(types, ["Organization", "ItemList", "BreadcrumbList", "FAQPage"]);
  assert.match(renderOperatorPageHtml(op, [tourA], { indexable: false }), /noindex, follow/);
});

test("tour page with an operator: breadcrumb, company line, company-wide label, More from, provider", () => {
  const op = ops.normalizeOperator({ slug: "test-co", status: "published", data: opDoc().data });
  const ctx = operatorContextFor(tourA, [op], [tourA, tourB, other]);
  assert.deepEqual(ctx.siblings.map((t) => t.slug), ["test-sunset"]);
  const html = renderTourPageHtml(tourA, [tourB, other], ctx);
  assert.deepEqual(findInlineCode(html), []);
  assert.match(html, /<a href="\/operators\/test-co">Test Co<\/a><span class="sep" aria-hidden="true">/);
  assert.match(html, /class="operator-strip">By <a href="\/operators\/test-co">Test Co<\/a> · 4\.9 on Google from 1,234 reviews across the company/);
  assert.match(html, /company-wide score, all Test Co tours/);
  assert.match(html, /More from Test Co/);
  assert.equal((html.match(/href="\/tours\/test-sunset"/g) || []).length >= 1, true);
  assert.match(html, /"provider":\{"@type":"Organization","name":"Test Co","@id":"https:\/\/tripreviewall\.com\/operators\/test-co#org"/);
  // A show-type operator: company line without a link, normal breadcrumb.
  const show = { ...op, pageType: "show" };
  const html2 = renderTourPageHtml(tourA, [], { op: show, hasPage: false, siblings: [] });
  assert.match(html2, /class="operator-strip">By Test Co ·/);
  assert.match(html2, /<a href="\/tours">Hawaii Tours<\/a>/);
  // No operator: page unchanged.
  assert.doesNotMatch(renderTourPageHtml(other, [], null), /operator-strip/);
});

test("operators hub lists companies by island", () => {
  const op = ops.normalizeOperator({ slug: "test-co", status: "published", data: opDoc().data });
  const html = renderOperatorsHubHtml([{ op, tourCount: 2, indexable: true }]);
  assert.deepEqual(findInlineCode(html), []);
  assert.match(html, /<h2 class="detail-section-title">Maui<\/h2>/);
  assert.match(html, /href="\/operators\/test-co"/);
});

test("the /mcp server lists the operator tools", () => {
  const { TOOLS } = require("../src/routes/mcpRoute");
  const names = TOOLS.map((t) => t.name);
  ["list_operators", "get_operator", "check_operator_json", "import_operator_json", "set_operator_status"].forEach((n) => assert.ok(names.includes(n), n));
});
