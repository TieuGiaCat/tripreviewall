/**
 * Operators (tour companies, shows, venues) — validation, normalization and
 * the tour ↔ operator join. Pure functions (no DB) so they can be unit-tested.
 *
 * One row in `operators` = one business. The data contract is shared with the
 * research step and with landing pages / Google Ads; it is documented in
 * /mnt/project-files/operators/README.md (project files) and mirrored here.
 *
 * File format (schemaVersion 1):
 *   { "schemaVersion": 1, "slug": "holo-holo-charters", "data": { ...DATA_SPEC... } }
 *
 * pageType:
 *   company  several different tours; customers search the company name → operator page
 *   venue    a park / place with several activities → operator page
 *   show     one famous show with seat packages → the show's tour page is the main page
 *   single   one famous tour → the tour page is the main page
 * Only company and venue get a public page at /operators/<slug>.
 */
const { checkSpec, allStrings, THEME, COMPLAINT } = require("./tourJson");
const { ISLANDS } = require("../ssr/islands");

const SCHEMA_VERSION = 1;
const PAGE_TYPES = ["company", "venue", "show", "single"];
const PAGE_TYPES_WITH_PAGE = ["company", "venue"];
const ISLAND_NAMES = ISLANDS.map((i) => i.name);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LEAK = /\[NEEDS DATA|\[TODO|\bNEEDS DATA\b|\bTODO\b|lorem ipsum/i;
/** An operator page is indexed from this many published tours (or seo.index: true). */
const MIN_TOURS_TO_INDEX = 2;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string";

const DATA_SPEC = {
  name: "string",
  aliases: "strings",
  pageType: "string",
  island: "string?",
  city: "string",
  tagline: "string",
  intro: "string",
  facts: ["array", { label: "string", value: "string" }],
  heroImage: "string?",
  ratings: ["array", { platform: "string", rating: "number?", count: "number?", asOf: "string", sourceUrl: "string" }],
  review: { methodology: "string", praise: ["array", THEME], complaints: ["array", COMPLAINT] },
  // tours[].compare is a free map (column key → text); checked separately.
  tours: "TOURS",
  compareColumns: ["array", { key: "string", label: "string" }],
  chooser: ["array", { if: "string", tourSlug: "string" }],
  policies: { cancellation: "string", checkIn: "string", ages: "string", weather: "string" },
  faq: ["array", { q: "string", a: "string" }],
  contact: { website: "string", phone: "string", email: "string", address: "string" },
  sources: ["array", { url: "string", what: "string", fetchedOn: "string" }],
  seo: { metaTitle: "string?", metaDescription: "string?", focusKeyphrase: "string?", index: "boolean?" },
  marketing: {
    brandKeywords: "strings", fareharborShortname: "string", landingPath: "string",
    adsCampaigns: ["array", { account: "string", name: "string" }], notes: "string",
  },
  updatedOn: "string",
  confidence: "string",
};

function checkTours(v, errors) {
  if (!Array.isArray(v)) { errors.push("data.tours: must be a list."); return; }
  v.forEach((t, i) => {
    const p = `data.tours[${i}]`;
    if (!isObj(t)) { errors.push(`${p}: must be an object.`); return; }
    Object.keys(t).forEach((k) => { if (!["slug", "bestFor", "compare"].includes(k)) errors.push(`${p}.${k}: unknown field (allowed: slug, bestFor, compare).`); });
    if (!isStr(t.slug) || !SLUG_RE.test(t.slug)) errors.push(`${p}.slug: required tour slug.`);
    if (t.bestFor !== undefined && !isStr(t.bestFor)) errors.push(`${p}.bestFor: must be text.`);
    if (t.compare !== undefined) {
      if (!isObj(t.compare)) errors.push(`${p}.compare: must be an object of column key → text.`);
      else Object.entries(t.compare).forEach(([k, x]) => { if (!isStr(x)) errors.push(`${p}.compare.${k}: must be text.`); });
    }
  });
}

/** checkSpec from tourJson.js does not know "boolean?"; handle it here. */
function checkSeoIndex(d, errors) {
  if (isObj(d.seo) && "index" in d.seo) {
    const v = d.seo.index;
    if (!(v === null || typeof v === "boolean")) errors.push("data.seo.index: must be true, false or null.");
  }
}

/**
 * Validates a parsed operator JSON → { errors, warnings }.
 * opts.tourSlugs: Set of existing tour slugs (to warn about unknown ones).
 */
function validateOperatorJson(doc, opts = {}) {
  const errors = [], warnings = [];
  if (!isObj(doc)) return { errors: ["The file must contain one JSON object (one operator)."], warnings };
  const top = ["schemaVersion", "slug", "data"];
  Object.keys(doc).forEach((k) => { if (!top.includes(k)) errors.push(`${k}: unknown top-level field (allowed: ${top.join(", ")}). "status" is not accepted — publish separately.`); });
  if (doc.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion: must be ${SCHEMA_VERSION}.`);
  if (!isStr(doc.slug) || !SLUG_RE.test(doc.slug)) errors.push("slug: required; lowercase letters, numbers and single hyphens only (e.g. holo-holo-charters).");
  else if (doc.slug === "index" || doc.slug === "page") errors.push(`slug: "${doc.slug}" is a reserved page name.`);
  if (!isObj(doc.data)) { errors.push("data: required object with the operator fields."); return { errors, warnings }; }

  const d = doc.data;
  const forSpec = { ...d };
  delete forSpec.tours;
  const spec = { ...DATA_SPEC }; delete spec.tours;
  const seo = isObj(forSpec.seo) ? { ...forSpec.seo } : forSpec.seo;
  if (isObj(seo)) { delete seo.index; forSpec.seo = seo; }
  spec.seo = { metaTitle: "string?", metaDescription: "string?", focusKeyphrase: "string?" };
  checkSpec(forSpec, spec, "data", errors);
  if ("tours" in d) checkTours(d.tours, errors);
  checkSeoIndex(d, errors);

  if (!isStr(d.name) || !d.name.trim()) errors.push("data.name: required.");
  if (!PAGE_TYPES.includes(d.pageType)) errors.push(`data.pageType: required, one of ${PAGE_TYPES.join(", ")}.`);
  if (d.island != null && isStr(d.island) && !ISLAND_NAMES.includes(d.island)) errors.push(`data.island: must be one of ${ISLAND_NAMES.join(", ")} (or null).`);
  if (Array.isArray(d.ratings)) d.ratings.forEach((r, i) => {
    if (isObj(r) && typeof r.rating === "number" && (r.rating < 0 || r.rating > 5)) errors.push(`data.ratings[${i}].rating: must be 0–5 (convert 10-point scores).`);
    if (isObj(r) && !(isStr(r.asOf) && r.asOf.trim())) warnings.push(`data.ratings[${i}]: no asOf date — readers can't tell how fresh it is.`);
  });
  if (isObj(d.contact) && isStr(d.contact.website) && d.contact.website && !/^https?:\/\//i.test(d.contact.website)) errors.push("data.contact.website: must start with http(s)://.");

  const tourSlugs = new Set(Array.isArray(d.tours) ? d.tours.filter(isObj).map((t) => t.slug) : []);
  if (Array.isArray(d.chooser)) d.chooser.forEach((c, i) => {
    if (isObj(c) && isStr(c.tourSlug) && tourSlugs.size && !tourSlugs.has(c.tourSlug)) warnings.push(`data.chooser[${i}].tourSlug "${c.tourSlug}" is not in data.tours.`);
  });
  if (opts.tourSlugs) {
    [...tourSlugs].filter((s) => !opts.tourSlugs.has(s)).forEach((s) => warnings.push(`data.tours: no tour with slug "${s}" on the site yet — it is skipped until it exists.`));
  }
  const cols = Array.isArray(d.compareColumns) ? d.compareColumns.filter(isObj).map((c) => c.key) : [];
  if (Array.isArray(d.tours)) d.tours.forEach((t, i) => {
    if (isObj(t) && isObj(t.compare)) Object.keys(t.compare).filter((k) => !cols.includes(k)).forEach((k) => warnings.push(`data.tours[${i}].compare.${k}: no compareColumns entry with key "${k}" — not shown.`));
  });

  allStrings(d, [], "data").forEach(({ path, value }) => { if (LEAK.test(value) && !path.startsWith("data.marketing")) errors.push(`${path}: contains a placeholder ("${value.slice(0, 40)}…").`); });
  if (PAGE_TYPES_WITH_PAGE.includes(d.pageType)) {
    if (!(isStr(d.intro) && d.intro.trim())) warnings.push("data.intro: empty — the operator page will be thin.");
    if (!(Array.isArray(d.ratings) && d.ratings.length)) warnings.push("data.ratings: no company-wide ratings — the page has no trust block.");
  }
  return { errors, warnings };
}

/** Operator data with every optional part present, so templates don't need guards. */
function normalizeOperator(row) {
  const d = (row && row.data) || {};
  const arr = (v) => (Array.isArray(v) ? v.filter((x) => x != null) : []);
  return {
    slug: row.slug,
    status: row.status || "draft",
    updatedAt: row.updated_at || null,
    name: d.name || row.slug,
    aliases: arr(d.aliases),
    pageType: PAGE_TYPES.includes(d.pageType) ? d.pageType : "company",
    island: d.island || "",
    city: d.city || "",
    tagline: d.tagline || "",
    intro: d.intro || "",
    facts: arr(d.facts).filter((f) => f.label && f.value),
    heroImage: d.heroImage || "",
    ratings: arr(d.ratings).filter((r) => r.platform && (r.rating != null || r.count != null)),
    review: { methodology: (d.review && d.review.methodology) || "", praise: arr(d.review && d.review.praise), complaints: arr(d.review && d.review.complaints) },
    tours: arr(d.tours).filter((t) => t.slug),
    compareColumns: arr(d.compareColumns).filter((c) => c.key && c.label),
    chooser: arr(d.chooser).filter((c) => c.if && c.tourSlug),
    policies: d.policies || {},
    faq: arr(d.faq).filter((f) => f.q && f.a),
    contact: d.contact || {},
    sources: arr(d.sources),
    seo: d.seo || {},
    marketing: d.marketing || {},
    updatedOn: d.updatedOn || "",
    confidence: d.confidence || "",
  };
}

function hasPage(op) { return PAGE_TYPES_WITH_PAGE.includes(op.pageType); }

const norm = (s) => String(s || "").trim().toLowerCase().replace(/[ʻ'’`]/g, "").replace(/\s+/g, " ");

/**
 * The operator a tour belongs to: tours.data.operatorSlug first, else the
 * tour's company equal to the operator name or one of its aliases.
 * `operators` is a list of normalized operators.
 */
function operatorForTour(tour, operators) {
  const explicit = tour.operatorSlug || (tour.data && tour.data.operatorSlug);
  if (explicit) return operators.find((o) => o.slug === explicit) || null;
  const company = norm(tour.company != null ? tour.company : tour.data && tour.data.company);
  if (!company) return null;
  return operators.find((o) => norm(o.name) === company || o.aliases.some((a) => norm(a) === company)) || null;
}

/**
 * The operator's published tours (public shape), in the order of data.tours,
 * then any other matching tour by price.
 */
function toursForOperator(op, allTours, operators) {
  const mine = allTours.filter((t) => { const o = operatorForTour(t, operators || [op]); return o && o.slug === op.slug; });
  const order = op.tours.map((t) => t.slug);
  const rank = (t) => { const i = order.indexOf(t.slug); return i < 0 ? 1e6 + (t.priceFrom || 0) : i; };
  return mine.sort((a, b) => rank(a) - rank(b) || a.slug.localeCompare(b.slug));
}

function isOperatorIndexable(op, tourCount) {
  if (!hasPage(op) || op.status !== "published") return false;
  if (op.seo && op.seo.index === false) return false;
  if (op.seo && op.seo.index === true) return true;
  return tourCount >= MIN_TOURS_TO_INDEX;
}

/**
 * True when a tour's displayed rating is really the operator's company-wide
 * one (same review count), so the tour page can label it honestly.
 */
function isCompanyWideRating(tour, op) {
  if (!op || !(tour.reviewCountTotal > 0)) return false;
  return op.ratings.some((r) => Number(r.count) === Number(tour.reviewCountTotal));
}

module.exports = {
  SCHEMA_VERSION, PAGE_TYPES, PAGE_TYPES_WITH_PAGE, DATA_SPEC, MIN_TOURS_TO_INDEX,
  validateOperatorJson, normalizeOperator, hasPage, operatorForTour, toursForOperator, isOperatorIndexable, isCompanyWideRating,
};
