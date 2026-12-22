/**
 * Which blog articles belong to an island, and which ones a tour page links to.
 *
 * Tour pages are the pages Google already crawls; new articles are not. A few
 * plain links from every tour page to the guides of its island help Google find
 * those articles, and help a visitor who is still planning.
 */
const { ISLANDS } = require("../ssr/islands");

const MAX_GUIDES = 5;
const ISLAND_NAMES = ISLANDS.map((i) => i.name);

// Words that say nothing about what an article covers.
const STOP_WORDS = new Set(["things", "to", "do", "in", "on", "the", "a", "and", "or", "of", "for", "best", "how", "much", "does",
  "time", "visit", "visiting", "trip", "guide", "cost", "tour", "tours", "vs", "hawaii", "hawaiian",
  ...ISLANDS.flatMap((i) => i.slug.split("-"))]);

/** "Big - Island", "big-island" and "Big Island" are the same island. */
function islandFromText(text) {
  const key = (s) => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
  return ISLAND_NAMES.find((n) => key(n) === key(text)) || null;
}

/** The article's topic decides; articles saved without one fall back to their category. */
function postIsland(post) {
  return islandFromText(post.topic || post.island) || islandFromText(post.category);
}

function matchScore(post, tourWords) {
  return post.slug.split("-").filter((w) => !STOP_WORDS.has(w) && tourWords.has(w)).length;
}

/** Same tour → same start position on every rebuild, different tours → different ones. */
function slugNumber(slug) {
  let n = 0;
  for (const ch of String(slug)) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return n;
}

/**
 * Up to 5 articles for a tour page: first the ones about the same thing (a luau
 * tour → the luau guide), then other guides of the island, then guides for all
 * of Hawaii. Guides of another island are never used. Equal guides are rotated
 * by tour, so each article gets links from some tour pages.
 */
function pickGuidesForTour(tour, posts) {
  const words = new Set(`${tour.slug} ${tour.title || ""} ${tour.tourType || ""}`.toLowerCase().split(/[^a-z0-9]+/));
  const usable = (posts || [])
    .map((post) => ({ post, island: postIsland(post) }))
    .filter((x) => !x.island || x.island === tour.island)
    .sort((a, b) => a.post.slug.localeCompare(b.post.slug));
  if (!usable.length) return [];
  const start = slugNumber(tour.slug) % usable.length;
  return [...usable.slice(start), ...usable.slice(0, start)]
    .map((x) => ({ post: x.post, score: matchScore(x.post, words) * 2 + (x.island ? 1 : 0) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_GUIDES)
    .map((x) => x.post);
}

module.exports = { postIsland, pickGuidesForTour, MAX_GUIDES };
