const { query } = require("../db");

const { SITE_URL } = require("../siteConfig");
const { ISLANDS } = require("../ssr/islands");
const { TOURS_PER_PAGE } = require("../ssr/listingTemplates");
const { isTourIndexable } = require("../lib/tourIndexing");
const { normalizeOperator, toursForOperator, isOperatorIndexable } = require("../lib/operators");


// Static pages that always exist, independent of DB content.
const STATIC_PAGES = [
  { path: "/", priority: "1.0" },
  { path: "/tours", priority: "0.9" },
  { path: "/blog", priority: "0.9" },
  { path: "/destinations", priority: "0.8" },
  ...ISLANDS.map((isl) => ({ path: `/destinations/${isl.slug}`, priority: "0.7" })),
  // /transportation is temporarily noindex (placeholder content) — left out on purpose.
  { path: "/about", priority: "0.4" },
  { path: "/contact", priority: "0.4" },
  { path: "/affiliate-disclosure", priority: "0.3" },
  { path: "/privacy-policy", priority: "0.3" },
];

function urlEntry(loc, lastmod, priority) {
  return `  <url>
    <loc>${loc}</loc>
    ${lastmod ? `<lastmod>${new Date(lastmod).toISOString().slice(0, 10)}</lastmod>` : ""}
    <priority>${priority}</priority>
  </url>`;
}

async function generateSitemap(req, res) {
  let tourRows = [];
  let allTourCount = 0;
  let postRows = [];
  let operatorEntries = [];
  try {
    const toursResult = await query(`SELECT slug, updated_at, data FROM tours WHERE status = 'published'`);
    allTourCount = toursResult.rows.length;
    // Tours marked noindex (lib/tourIndexing.js) stay on the site but out of the sitemap.
    tourRows = toursResult.rows.filter(isTourIndexable);
    const postsResult = await query(`SELECT slug, updated_at FROM posts WHERE status = 'published'`);
    postRows = postsResult.rows;
    try {
      const { toPublicShape } = require("./publicApi");
      const ops = (await query(`SELECT slug, status, updated_at, data FROM operators WHERE status = 'published'`)).rows.map(normalizeOperator);
      const allTours = toursResult.rows.map((r) => toPublicShape({ ...r, island: null, price_from: null }));
      operatorEntries = ops.filter((op) => isOperatorIndexable(op, toursForOperator(op, allTours, ops).length));
    } catch (err) {
      if (err.code !== "42P01") console.error("[sitemap] operators query failed:", err.message);
    }
  } catch (err) {
    console.error("[sitemap] query failed:", err.message);
    // Fall through and still emit the static pages — a partial sitemap
    // beats a 500 error for a crawler.
  }

  const entries = [
    ...STATIC_PAGES.map((p) => urlEntry(`${SITE_URL}${p.path}`, null, p.priority)),
    ...Array.from({ length: Math.max(0, Math.ceil(allTourCount / TOURS_PER_PAGE) - 1) }, (_, i) => urlEntry(`${SITE_URL}/tours/page/${i + 2}`, null, "0.5")),
    ...tourRows.map((t) => urlEntry(`${SITE_URL}/tours/${t.slug}`, t.updated_at, "0.8")),
    ...postRows.map((p) => urlEntry(`${SITE_URL}/blog/${p.slug}`, p.updated_at, "0.6")),
    ...(operatorEntries.length ? [urlEntry(`${SITE_URL}/operators`, null, "0.6")] : []),
    ...operatorEntries.map((op) => urlEntry(`${SITE_URL}/operators/${op.slug}`, op.updatedAt, "0.8")),
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join("\n")}
</urlset>`;

  res.writeHead(200, {
    "Content-Type": "application/xml; charset=utf-8",
    "Cache-Control": "public, max-age=3600",
  });
  res.end(xml);
}

module.exports = { generateSitemap };
