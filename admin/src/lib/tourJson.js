/**
 * Tour JSON import — validation, normalization, merge and diff.
 * Pure functions (no DB, no network) so they can be unit-tested; the route in
 * routes/tourJsonImportRoutes.js does the I/O.
 *
 * File format (schemaVersion 1) — mirrors one `tours` row:
 *   {
 *     "schemaVersion": 1,
 *     "slug": "mauka-warriors-luau",          // match key: create or update
 *     "island": "Oahu",                        // one of ssr/islands.js names, or null
 *     "priceFrom": 147.34,                     // tours.price_from
 *     "durationMinutes": 240,                  // tours.duration_minutes
 *     "data": { ...tours.data... }             // see DATA_SPEC below
 *   }
 * Status is never read from the file: an import always saves the tour as Draft.
 * Keys present in "data" replace the stored value; keys left out are kept.
 */
const { ISLANDS } = require("../ssr/islands");
const { checkLink, checkCalendarScript } = require("./affiliateLinks");
const { CODE_RE } = require("./tourPromo");

const SCHEMA_VERSION = 1;
const ISLAND_NAMES = ISLANDS.map((i) => i.name);
const RATING_KEYS = ["google", "tripadvisor", "getyourguide", "viator"];
const COMPUTED_KEYS = ["seo", "aggregatedRating", "reviewCountTotal"];
const LEAK = /\[NEEDS DATA|\[TODO|\bNEEDS DATA\b|\[RATINGS TABLE/i;

/* ---------- tiny type helpers ---------- */
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string";
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isStrArr = (v) => Array.isArray(v) && v.every(isStr);

/* ---------- spec ----------
   type: "string" | "string?" (string or null) | "number" | "number?" | "boolean"
         | "strings" (array of strings) | object spec | ["array", itemSpec] */
const THEME = { title: "string", count: "string", summary: "string", example: "string" };
const COMPLAINT = { ...THEME, note: "string", recency: "string", operatorResponse: "string" };
const CONTENT_SPEC = {
  overview: { verdictSnippet: "string", highlights: "strings", whatToExpect: "strings", included: "strings", notIncluded: "strings", whatToBring: "strings", restrictions: "strings", cancellationPolicy: "string" },
  location: { meetingPoint: "string", checkIn: "string", parking: "string" },
  review: {
    methodology: "string",
    ratings: ["array", { platform: "string", rating: "number?", count: "number?", asOf: "string", sourceUrl: "string" }],
    praise: ["array", THEME],
    complaints: ["array", COMPLAINT],
    operatorWide: "string",
  },
  verdict: { intro: "string", bookIf: "strings", skipIf: "strings", tips: "strings", cta: "string" },
  faq: ["array", { q: "string", a: "string" }],
  contact: { website: "string", address: "string", hours: "string" },
  sources: ["array", { url: "string", what: "string" }],
  confidence: "string",
  updatedOn: "string",
};
const DATA_SPEC = {
  name: "string", company: "string", operatorSlug: "string?", contactPhone: "string?", contactEmail: "string?",
  city: "string", tourType: "string", durationLabel: "string", fareharborShortname: "string",
  fareharborRegularLink: "string", fareharborCalendarScript: "string", fareharborItemId: "string?",
  editorsPick: "boolean", highlights: "strings", fullDescription: "string",
  focusKeyphrase: "string?", metaTitle: "string?", metaDescription: "string?",
  verdict: { headline: "string", goodFor: "strings", worthKnowing: "strings", closingNote: "string?", reviewedByDate: "string?" },
  googleSnapshot: { summaryText: "string", lastCheckedDate: "string?" },
  ratingsBySource: { google: { avg: "number?", count: "number?", show: "boolean" }, tripadvisor: { avg: "number?", count: "number?", show: "boolean" }, getyourguide: { avg: "number?", count: "number?", show: "boolean" }, viator: { avg: "number?", count: "number?", show: "boolean" } },
  ratingDistribution: { star5: "number", star4: "number", star3: "number", star2: "number", star1: "number" },
  content: CONTENT_SPEC,
  bookingLinks: { fareharbor: { show: "boolean" }, tripadvisor: { url: "string", show: "boolean" }, getyourguide: { url: "string", show: "boolean" }, viator: { url: "string", show: "boolean" } },
  location: { lat: "number", lng: "number" },
  packages: { show: "boolean", items: ["array", { name: "string", price: "number?", features: "strings", bookingUrl: "string" }] },
  variants: "strings",
  gallery: "strings",
  promo: { code: "string", offer: "string", terms: "string", validUntil: "string?" },
};

/** Walks value against spec, pushing "path: problem" messages. Unknown keys are errors (catches typos). */
function checkSpec(value, spec, path, errors) {
  if (Array.isArray(spec) && spec[0] === "array") {
    if (!Array.isArray(value)) { errors.push(`${path}: must be a list.`); return; }
    value.forEach((item, i) => checkSpec(item, spec[1], `${path}[${i}]`, errors));
    return;
  }
  if (isObj(spec)) {
    if (value === null && path.split(".").length > 1) return; // null object = "none" (e.g. location: null)
    if (!isObj(value)) { errors.push(`${path}: must be an object.`); return; }
    Object.keys(value).forEach((k) => {
      if (!(k in spec)) errors.push(`${path}.${k}: unknown field (check the spelling — allowed: ${Object.keys(spec).join(", ")}).`);
      else checkSpec(value[k], spec[k], `${path}.${k}`, errors);
    });
    return;
  }
  const ok = {
    string: isStr(value), "string?": value === null || isStr(value),
    number: isNum(value), "number?": value === null || isNum(value),
    boolean: typeof value === "boolean", strings: isStrArr(value),
  }[spec];
  if (!ok) errors.push(`${path}: must be ${{ string: "text", "string?": "text or null", number: "a number", "number?": "a number or null", boolean: "true or false", strings: "a list of texts" }[spec]}.`);
}

/** Collects every string in an object (for leak / content checks). */
function allStrings(v, out = [], path = "") {
  if (isStr(v)) out.push({ path, value: v });
  else if (Array.isArray(v)) v.forEach((x, i) => allStrings(x, out, `${path}[${i}]`));
  else if (isObj(v)) Object.entries(v).forEach(([k, x]) => allStrings(x, out, path ? `${path}.${k}` : k));
  return out;
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Validates a parsed tour JSON.
 * opts.isReservedSlug(slug) → boolean (from ssr/generator).
 * → { errors: [..], warnings: [..] }   (errors block the import)
 */
function validateTourJson(doc, opts = {}) {
  const errors = [], warnings = [];
  if (!isObj(doc)) return { errors: ["The file must contain one JSON object (one tour)."], warnings };

  const top = ["schemaVersion", "slug", "island", "priceFrom", "durationMinutes", "data"];
  Object.keys(doc).forEach((k) => { if (!top.includes(k)) errors.push(`${k}: unknown top-level field (allowed: ${top.join(", ")}). "status" is not accepted — imports always save as Draft.`); });
  if (doc.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion: must be ${SCHEMA_VERSION}.`);
  if (!isStr(doc.slug) || !SLUG_RE.test(doc.slug)) errors.push("slug: required; lowercase letters, numbers and single hyphens only (e.g. mauka-warriors-luau).");
  else if (opts.isReservedSlug && opts.isReservedSlug(doc.slug)) errors.push(`slug: "${doc.slug}" is a reserved page name.`);
  if (doc.island !== undefined && doc.island !== null && !ISLAND_NAMES.includes(doc.island)) errors.push(`island: must be one of ${ISLAND_NAMES.join(", ")} (or null).`);
  if (doc.priceFrom !== undefined && doc.priceFrom !== null && !(isNum(doc.priceFrom) && doc.priceFrom >= 0)) errors.push("priceFrom: must be a number ≥ 0 (or null).");
  if (doc.durationMinutes !== undefined && doc.durationMinutes !== null && !(Number.isInteger(doc.durationMinutes) && doc.durationMinutes > 0)) errors.push("durationMinutes: must be a whole number of minutes (or null).");
  if (!isObj(doc.data)) { errors.push("data: required object with the tour fields."); return { errors, warnings }; }

  const d = { ...doc.data };
  COMPUTED_KEYS.forEach((k) => { if (k in d) { warnings.push(`data.${k} is calculated by the admin — the value in the file is ignored.`); delete d[k]; } });
  checkSpec(d, DATA_SPEC, "data", errors);

  if (!isStr(d.name) || !d.name.trim()) errors.push("data.name: required.");

  // Affiliate links: a FareHarbor link without our IDs earns nothing → block.
  if (isStr(d.fareharborRegularLink) && d.fareharborRegularLink.trim()) {
    if (!/^https:\/\//i.test(d.fareharborRegularLink)) errors.push("data.fareharborRegularLink: must start with https://.");
    const p = checkLink("fareharbor", d.fareharborRegularLink); if (p) errors.push(`data.fareharborRegularLink: ${p}`);
  }
  if (isStr(d.fareharborCalendarScript)) { const p = checkCalendarScript(d.fareharborCalendarScript); if (p) errors.push(`data.fareharborCalendarScript: ${p}`); }
  if (isObj(d.packages) && Array.isArray(d.packages.items)) {
    if (d.packages.items.length > 10) errors.push("data.packages.items: at most 10 packages.");
    d.packages.items.forEach((it, i) => {
      if (isObj(it) && isStr(it.bookingUrl) && it.bookingUrl.trim()) {
        const p = checkLink("fareharbor", it.bookingUrl); if (p) errors.push(`data.packages.items[${i}].bookingUrl: ${p}`);
      }
    });
  }
  if (isObj(d.bookingLinks)) {
    ["getyourguide", "viator"].forEach((k) => {
      const b = d.bookingLinks[k];
      if (isObj(b) && b.show && isStr(b.url)) { const p = checkLink(k, b.url); if (p) errors.push(`data.bookingLinks.${k}.url: ${p}`); }
    });
  }

  // Numbers in range
  if (isObj(d.ratingsBySource)) RATING_KEYS.forEach((k) => {
    const r = d.ratingsBySource[k]; if (!isObj(r)) return;
    if (isNum(r.avg) && (r.avg < 0 || r.avg > 5)) errors.push(`data.ratingsBySource.${k}.avg: must be 0–5.`);
    if (isNum(r.count) && (r.count < 0 || !Number.isInteger(r.count))) errors.push(`data.ratingsBySource.${k}.count: must be a whole number ≥ 0.`);
  });
  if (isObj(d.ratingDistribution)) {
    const vals = ["star5", "star4", "star3", "star2", "star1"].map((k) => d.ratingDistribution[k]);
    if (vals.every(isNum)) {
      if (vals.some((v) => v < 0 || v > 100)) errors.push("data.ratingDistribution: each value is a percentage 0–100.");
      const sum = vals.reduce((a, b) => a + b, 0);
      if (sum !== 0 && (sum < 98 || sum > 102)) errors.push(`data.ratingDistribution: percentages add up to ${sum}, expected about 100.`);
    }
  }
  if (isObj(d.location) && isNum(d.location.lat) && isNum(d.location.lng)) {
    if (Math.abs(d.location.lat) > 90 || Math.abs(d.location.lng) > 180) errors.push("data.location: lat/lng out of range.");
  }
  if (Array.isArray(d.gallery)) d.gallery.forEach((g, i) => {
    if (isStr(g) && !/^\/uploads\//.test(g) && !/^https:\/\//i.test(g)) errors.push(`data.gallery[${i}]: must be an https:// image URL (it is downloaded on import) or an existing /uploads/ path.`);
  });

  // Internal notes must never reach a public page.
  allStrings(d).forEach(({ path, value }) => { if (LEAK.test(value)) errors.push(`data.${path}: contains an internal note ("NEEDS DATA" / "TODO" / placeholder) — remove it before importing.`); });

  // Soft checks (do not block)
  if (isStr(d.metaTitle) && d.metaTitle.length > 70) warnings.push(`data.metaTitle is ${d.metaTitle.length} characters (aim for 50–70).`);
  if (isStr(d.metaDescription) && d.metaDescription.length > 170) warnings.push(`data.metaDescription is ${d.metaDescription.length} characters (aim for 150–170).`);
  if (isObj(d.promo)) {
    if (isStr(d.promo.code) && d.promo.code && !CODE_RE.test(d.promo.code)) errors.push("data.promo.code: letters, digits, - or _ only (2–30 characters).");
    if (isStr(d.promo.validUntil) && !/^\d{4}-\d{2}-\d{2}$/.test(d.promo.validUntil)) errors.push("data.promo.validUntil: use YYYY-MM-DD, or null for no end date.");
  }
  if (!d.fareharborRegularLink) warnings.push("data.fareharborRegularLink is empty — the page will have no FareHarbor button.");

  return { errors, warnings };
}

/* ---------- normalize / merge ---------- */
const DEFAULT_DATA = () => ({
  name: "", company: "", contactPhone: null, contactEmail: null, city: "", tourType: "", durationLabel: "",
  fareharborRegularLink: "", fareharborCalendarScript: "", fareharborItemId: null, editorsPick: false,
  highlights: [], fullDescription: "", focusKeyphrase: null, metaTitle: null, metaDescription: null,
  verdict: { headline: "", goodFor: [], worthKnowing: [], closingNote: null, reviewedByDate: null },
  googleSnapshot: { summaryText: "", lastCheckedDate: null },
  ratingsBySource: {}, content: null,
  ratingDistribution: { star5: 0, star4: 0, star3: 0, star2: 0, star1: 0 },
  bookingLinks: { fareharbor: { show: true }, tripadvisor: { url: "", show: false }, getyourguide: { url: "", show: false }, viator: { url: "", show: false } },
  location: null, packages: { show: false, items: [] }, variants: [], gallery: [],
});

/**
 * New tours.data = defaults ← existing data ← keys present in the file.
 * Gallery: the file's list (already resolved to /uploads/ paths) comes first;
 * images already on the tour but not in the file are kept after it.
 */
function mergeTourData(existingData, fileData, resolvedGallery) {
  const base = { ...DEFAULT_DATA(), ...(existingData || {}) };
  const incoming = { ...fileData };
  COMPUTED_KEYS.forEach((k) => delete incoming[k]);
  const merged = { ...base, ...incoming };
  if (isObj(incoming.bookingLinks)) merged.bookingLinks = { ...base.bookingLinks, ...incoming.bookingLinks };
  if (Array.isArray(resolvedGallery)) {
    const kept = (base.gallery || []).filter((g) => !resolvedGallery.includes(g));
    merged.gallery = [...resolvedGallery, ...kept];
  }
  return merged;
}

/* ---------- diff ---------- */
function short(v) {
  if (v === undefined) return "—";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 140 ? s.slice(0, 137) + "…" : s;
}
function same(a, b) { return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b); }

/**
 * Field-by-field change list between the stored tour and what the import will write.
 * Goes one level into data.content so the report says e.g. "content.review changed".
 * → [{ field, kind: "added"|"changed"|"removed", before, after }]
 */
function diffTour(existingRow, next) {
  const out = [];
  const add = (field, before, after) => {
    if (same(before, after)) return;
    const empty = (x) => x === undefined || x === null || x === "" || (Array.isArray(x) && !x.length);
    out.push({ field, kind: empty(before) ? "added" : empty(after) ? "removed" : "changed", before: short(before), after: short(after) });
  };
  const e = existingRow || { data: {} };
  add("status", e.status, next.status);
  add("island", e.island, next.island);
  add("price_from", e.price_from != null ? Number(e.price_from) : null, next.price_from);
  add("duration_minutes", e.duration_minutes != null ? Number(e.duration_minutes) : null, next.duration_minutes);
  const ed = e.data || {}, nd = next.data || {};
  const keys = Array.from(new Set([...Object.keys(ed), ...Object.keys(nd)])).filter((k) => k !== "seo").sort();
  keys.forEach((k) => {
    if (k === "content" && isObj(ed.content) && isObj(nd.content)) {
      Array.from(new Set([...Object.keys(ed.content), ...Object.keys(nd.content)])).sort().forEach((ck) => add(`content.${ck}`, ed.content[ck], nd.content[ck]));
    } else add(k, ed[k], nd[k]);
  });
  return out;
}

module.exports = { SCHEMA_VERSION, DATA_SPEC, CONTENT_SPEC, validateTourJson, mergeTourData, diffTour, DEFAULT_DATA, checkSpec, allStrings, THEME, COMPLAINT };
