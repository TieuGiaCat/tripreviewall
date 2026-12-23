const { query } = require("../db");
const { LEGACY_EDITORS_PICK_SLUGS } = require("../siteConfig");
const { ratingSummary, ratingDistribution, ratingScore } = require("../lib/tourRating");

/**
 * Maps a DB row (id, slug, status, island, price_from, data{...}) to the
 * exact JSON shape the public website already expects (matches the field
 * names in the former static data/tours-full.js), so the frontend rendering
 * code (tourCardTemplate, tour-detail.js, etc.) needs zero changes beyond
 * swapping its data source.
 */
function toPublicShape(row) {
  const d = row.data || {};
  const rating = ratingSummary(d);
  return {
    slug: row.slug,
    title: d.name || row.slug,
    company: d.company || "",
    contactPhone: d.contactPhone || "",
    contactEmail: d.contactEmail || "",
    island: row.island || "",
    city: d.city || "",
    tourType: d.tourType || "Tour",
    duration: d.durationLabel || "—",
    highlights: d.highlights || [],
    fullDescription: d.fullDescription || "",
    metaTitle: d.metaTitle || "",
    metaDescription: d.metaDescription || "",
    verdict: d.verdict || {},
    googleSnapshot: d.googleSnapshot || {},
    variants: d.variants || [],
    editorsPick: typeof d.editorsPick === "boolean" ? d.editorsPick : LEGACY_EDITORS_PICK_SLUGS.includes(row.slug),
    packages: d.packages || { show: false, items: [] },
    content: d.content || null, // structured page content (see ssr/tourContent.js)
    fareharborItemId: d.fareharborItemId || "",
    fareharborRegularLink: d.fareharborRegularLink || "",
    fareharborCalendarScript: d.fareharborCalendarScript || "",
    gallery: d.gallery || [],
    ratingsBySource: d.ratingsBySource || {},
    location: d.location || null,
    bookingLinks: d.bookingLinks || {},
    promo: d.promo || null, // reader discount code, see lib/tourPromo.js
    priceFrom: row.price_from != null ? Number(row.price_from) : null,
    // Real ratings only (see lib/tourRating.js): null when none were collected.
    aggregatedRating: rating.rating,
    reviewCountTotal: rating.count,
    ratingSource: rating.source,
    ratingSourceCount: rating.sources,
    ratingScore: ratingScore(rating),
    ratingDistribution: ratingDistribution(d),
  };
}

/** Only what a tour card needs (C8) — ~10× smaller than the full shape. */
function toCardShape(row) {
  const t = toPublicShape(row);
  return {
    slug: t.slug, title: t.title, company: t.company, island: t.island, tourType: t.tourType,
    gallery: t.gallery.slice(0, 1), priceFrom: t.priceFrom, aggregatedRating: t.aggregatedRating,
    reviewCountTotal: t.reviewCountTotal, ratingSource: t.ratingSource, ratingScore: t.ratingScore, editorsPick: t.editorsPick,
    fareharborRegularLink: t.fareharborRegularLink ? "1" : "", // only "is there one?" matters for the card
    bookingLinks: { fareharbor: { show: !(t.bookingLinks.fareharbor && t.bookingLinks.fareharbor.show === false) } },
  };
}

async function listPublishedTours(req, res) {
  const cardsOnly = new URL(req.url, "http://x").searchParams.get("fields") === "card";
  try {
    const result = await query(
      `SELECT slug, island, price_from, data FROM tours WHERE status = 'published' ORDER BY updated_at DESC`
    );
    const body = JSON.stringify(result.rows.map(cardsOnly ? toCardShape : toPublicShape));
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60", // light caching — data changes only when an editor publishes
      "Access-Control-Allow-Origin": "*",
    });
    res.end(body);
  } catch (err) {
    console.error("[public-api] listPublishedTours failed:", err.message);
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Could not load tours." }));
  }
}

async function getPublishedTourBySlug(req, res, slug) {
  try {
    const result = await query(
      `SELECT slug, island, price_from, data FROM tours WHERE status = 'published' AND slug = $1 LIMIT 1`,
      [slug]
    );
    if (result.rows.length === 0) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Not found." }));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify(toPublicShape(result.rows[0])));
  } catch (err) {
    console.error("[public-api] getPublishedTourBySlug failed:", err.message);
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Could not load tour." }));
  }
}

/* ============================================================
   Blog Posts
   ============================================================ */
function toPostPublicShape(row) {
  const d = row.data || {};
  return {
    slug: row.slug,
    title: d.title || row.slug,
    category: row.category || "",
    island: row.island_tag || null, // kept for the island pages; the same value is the post's topic
    topic: row.island_tag || null,
    contentFormat: row.content_format || "listicle",
    author: d.authorName || "",
    authorSlug: d.authorSlug || null,
    excerpt: d.excerpt || "",
    body: d.body || "",
    readTime: d.readTimeMinutes || null,
    tags: d.tags || [],
    disclosureText: d.disclosureText || "",
    relatedTourSlug: d.relatedTourSlug || null,
    featuredImage: d.featuredImage || null,
    metaTitle: d.metaTitle || null,
    metaDescription: d.metaDescription || null,
    canonicalUrl: d.canonicalUrl || null,
    featuredPillar: !!d.featuredPillar,
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
  };
}

async function listPublishedPosts(req, res) {
  try {
    const result = await query(
      `SELECT slug, category, island_tag, content_format, published_at, updated_at, data
       FROM posts WHERE status = 'published' ORDER BY updated_at DESC`
    );
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify(result.rows.map(toPostPublicShape)));
  } catch (err) {
    console.error("[public-api] listPublishedPosts failed:", err.message);
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Could not load posts." }));
  }
}

async function getPublishedPostBySlug(req, res, slug) {
  try {
    const result = await query(
      `SELECT slug, category, island_tag, content_format, published_at, updated_at, data
       FROM posts WHERE status = 'published' AND slug = $1 LIMIT 1`,
      [slug]
    );
    if (result.rows.length === 0) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Not found." }));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify(toPostPublicShape(result.rows[0])));
  } catch (err) {
    console.error("[public-api] getPublishedPostBySlug failed:", err.message);
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Could not load post." }));
  }
}

module.exports = { listPublishedTours, getPublishedTourBySlug, listPublishedPosts, getPublishedPostBySlug, toPublicShape, toPostPublicShape };
