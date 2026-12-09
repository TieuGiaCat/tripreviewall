/**
 * The rating a tour shows on cards, in its page header and in blog embeds.
 *
 * The first import (September 2026) gave every tour the same stand-in numbers:
 * aggregatedRating 4.5, reviewCountTotal 250 and a 70/20/6/3/1 histogram.
 * They are not real, so they are ignored here. What is shown instead:
 *
 *   1. Ratings entered in Admin → Tours → tab 2 (data.ratingsBySource): the
 *      stored aggregatedRating/reviewCountTotal, which the admin computes from
 *      those platforms when it saves.
 *   2. Otherwise the researched public scores in data.content.review.ratings:
 *      the platform with the most reviews, named ("4.8 · 1,234 on TripAdvisor").
 *      Counts are not added up across platforms, because the same reviews are
 *      often mirrored on several sites (FareHarbor-powered marketplaces).
 *   3. Nothing collected: no stars at all, never a made-up number.
 */

const OPERATOR_SITE = "Operator's website";
const PLACEHOLDER = { rating: 4.5, count: 250 };
const EMPTY_DISTRIBUTION = { star5: 0, star4: 0, star3: 0, star2: 0, star1: 0 };

const ADMIN_PLATFORMS = [
  { key: "google", name: "Google Maps" },
  { key: "tripadvisor", name: "TripAdvisor" },
  { key: "getyourguide", name: "GetYourGuide" },
  { key: "viator", name: "Viator" },
];

// Researched sources saved as "Other" are named after the site their link
// points to; so are 10-point scores saved under a 5-point platform's name.
const HOST_NAMES = {
  "tripadvisor.com": "TripAdvisor",
  "viator.com": "Viator",
  "getyourguide.com": "GetYourGuide",
  "veltra.com": "VELTRA",
  "google.com": "Google",
  "maps.google.com": "Google",
  "maps.app.goo.gl": "Google",
  "greetwell.com": "Greetwell",
  "tripoutside.com": "TripOutside",
  "hawaii.com": "Hawaii.com",
  "to-hawaii.com": "To-Hawaii.com",
  "hawaiiactivities.com": "VELTRA",
  "facebook.com": "Facebook",
  "yelp.com": "Yelp",
  "expedia.com": "Expedia",
  "klook.com": "Klook",
  "fishingbooker.com": "FishingBooker",
  "funex.com": "Funex",
  "travelocity.com": "Travelocity",
  "civitatis.com": "Civitatis",
  "airbnb.com": "Airbnb",
  "tiqets.com": "Tiqets",
  "kauai.com": "Kauai.com",
  "pelago.com": "Pelago",
};

function isPlaceholderRating(d) {
  return !!d && Number(d.aggregatedRating) === PLACEHOLDER.rating && Number(d.reviewCountTotal) === PLACEHOLDER.count;
}

function hasAdminRatings(d) {
  const rbs = (d && d.ratingsBySource) || {};
  return ADMIN_PLATFORMS.some((p) => rbs[p.key] && rbs[p.key].avg != null && rbs[p.key].avg !== "");
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch (_) { return ""; }
}

function platformName(r, operatorSite) {
  const p = String((r && r.platform) || "").trim();
  const host = hostOf(r && r.sourceUrl);
  if (p && p.toLowerCase() !== "other" && !(Number(r.rating) > 5 && host)) return p;
  if (host && HOST_NAMES[host]) return HOST_NAMES[host];
  if (!host) return "another review site";
  if (operatorSite && host === hostOf(operatorSite)) return OPERATOR_SITE;
  return host;
}

/** Expedia, Travelocity and Civitatis score out of 10; everything shown is out of 5. */
function outOfFive(n) { return n > 5 ? Math.round((n / 2) * 100) / 100 : n; }

/**
 * Every platform score that may be shown, in the order the tour page lists
 * them: Admin tab 2 entries if any, else the researched ones.
 * Each: { name, avg, count (0 = not shown by the platform), asOf }.
 */
function ratingSources(t) {
  const rbs = (t && t.ratingsBySource) || {};
  const fromAdmin = ADMIN_PLATFORMS
    .filter((p) => {
      const r = rbs[p.key];
      if (!r || r.avg == null || r.avg === "") return false;
      return typeof r.show === "boolean" ? r.show : p.key !== "google";
    })
    .map((p) => ({ name: p.name, avg: Number(rbs[p.key].avg), count: Number(rbs[p.key].count) || 0, asOf: "" }));
  if (fromAdmin.length) return fromAdmin;
  const list = t && t.content && t.content.review && Array.isArray(t.content.review.ratings) ? t.content.review.ratings : [];
  const site = t && t.content && t.content.contact && t.content.contact.website;
  return list
    .filter((r) => r && r.rating != null && r.rating !== "" && Number(r.rating) > 0)
    .map((r) => ({ name: platformName(r, site), avg: outOfFive(Number(r.rating)), count: Number(r.count) || 0, asOf: r.asOf || "",
      ...(Number(r.rating) > 5 ? { outOf10: Number(r.rating) } : {}) }));
}

/**
 * The headline rating: { rating, count, source, sources }.
 *   rating  number rounded to 0.1, or null when nothing was collected
 *   count   reviews behind that number, or null when the platform hides it
 *   source  platform name when the number is one platform's score, else ""
 *   sources how many platform scores the tour page lists
 */
function ratingSummary(d) {
  d = d || {};
  const sources = ratingSources(d);
  const stored = Number(d.aggregatedRating);
  if (stored > 0 && !isPlaceholderRating(d)) {
    const count = Number(d.reviewCountTotal) || null;
    const one = sources.length === 1 ? sources[0].name : "";
    return { rating: Math.round(stored * 10) / 10, count, source: one, sources: sources.length };
  }
  if (!sources.length) return { rating: null, count: null, source: "", sources: 0 };
  const best = sources.reduce((a, b) => (b.count > a.count ? b : a), sources[0]);
  return { rating: Math.round(best.avg * 10) / 10, count: best.count || null, source: best.name, sources: sources.length };
}

/** Real star histogram, or all zeros when only the stand-in one is stored. */
function ratingDistribution(d) {
  if (!d || !d.ratingDistribution) return { ...EMPTY_DISTRIBUTION };
  const r = d.ratingDistribution;
  const stand_in = r.star5 === 70 && r.star4 === 20 && r.star3 === 6 && r.star2 === 3 && r.star1 === 1;
  return stand_in && !hasAdminRatings(d) ? { ...EMPTY_DISTRIBUTION } : r;
}

/**
 * Sort key for "Top Rated": the score pulled toward 4.3 when few reviews back
 * it (a 5.0 from 6 reviews should not beat a 4.8 from 3,000). Tours with a
 * score but no visible count rank as if they had 10 reviews; unrated tours last.
 */
function ratingScore(s) {
  if (!s || !(s.rating > 0)) return -1;
  const n = s.count || 10, m = 50, prior = 4.3;
  return Math.round(((s.rating * n + prior * m) / (n + m)) * 1000) / 1000;
}

/** "(1,234 on TripAdvisor)", "(on VELTRA)", "(1,234 reviews)". */
function ratingCountLabel(s) {
  if (!s || !(s.rating > 0)) return "";
  const n = s.count ? s.count.toLocaleString("en-US") : "";
  const where = s.source === OPERATOR_SITE ? "the operator's website" : s.source;
  if (where) return n ? `${n} on ${where}` : `on ${where}`;
  return n ? `${n} reviews` : "";
}

module.exports = {
  isPlaceholderRating, ratingSources, ratingSummary, ratingDistribution, ratingScore, ratingCountLabel, platformName,
};
