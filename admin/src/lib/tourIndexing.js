/**
 * Which tour pages Google should index.
 *
 * A young domain with 260+ similar tour pages gets most of them parked as
 * "Discovered – currently not indexed". Google spends its attention better on
 * fewer, stronger pages, so a tour page is indexed only when people actually
 * look for that tour (many public reviews) and its research is not thin.
 * Every other tour page stays on the site for visitors and keeps passing links
 * ("noindex, follow"), but is left out of the sitemap.
 *
 * Order of the rules (first match wins):
 *   1. data.seoIndex = "index" or "noindex" — a manual choice for one tour.
 *   2. ALWAYS_INDEX_SLUGS — tours we run Google Ads for.
 *   3. Research marked confidence "low" → noindex.
 *   4. Busiest public review count (lib/tourRating.js) >= MIN_REVIEWS → index.
 *
 * To change how many tours are indexed, change MIN_REVIEWS and run
 * `npm run regenerate-all`.
 */
const { ratingSummary } = require("./tourRating");

const MIN_REVIEWS = 500;

const ALWAYS_INDEX_SLUGS = new Set([
  "mauka-warriors-luau",
]);

/** `t` is a DB row ({ slug, data }) or the public shape ({ slug, content, reviewCountTotal, … }). */
function isTourIndexable(t) {
  if (!t) return false;
  const d = t.data || t;
  const manual = String(d.seoIndex || "").toLowerCase();
  if (manual === "index") return true;
  if (manual === "noindex") return false;
  if (ALWAYS_INDEX_SLUGS.has(t.slug)) return true;
  const content = d.content || {};
  if (String(content.confidence || "").toLowerCase() === "low") return false;
  const count = t.data ? ratingSummary(d).count : t.reviewCountTotal;
  return (Number(count) || 0) >= MIN_REVIEWS;
}

module.exports = { isTourIndexable, MIN_REVIEWS, ALWAYS_INDEX_SLUGS };
