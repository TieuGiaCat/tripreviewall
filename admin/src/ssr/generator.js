const fs = require("fs");
const path = require("path");
const { query } = require("../db");
const { toPublicShape, toPostPublicShape } = require("../routes/publicApi");
const { renderTourPageHtml } = require("./tourTemplate");
const { renderPostPageHtml } = require("./postTemplate");
const { TOURS_PER_PAGE, renderToursIndexHtml, renderBlogIndexHtml, renderDestinationsHubHtml, renderIslandPageHtml, ISLANDS } = require("./listingTemplates");
const { renderHomeHtml } = require("./homeTemplate");
const { applyMetaTags } = require("../lib/pageSeo");
const { ensureSocialTags } = require("./sharedHtml");
const { ensureSiteInfo } = require("../lib/siteInfo");
const { PAGES_DIR } = require("../siteConfig");
const { parsePageSource, renderStaticPage } = require("./pageTemplate");
const { assetV } = require("./assetVersion");
const { isTourIndexable } = require("../lib/tourIndexing");
const { pickGuidesForTour } = require("../lib/islandGuides");
const { normalizeOperator, operatorForTour, toursForOperator, hasPage, isOperatorIndexable } = require("../lib/operators");
const { renderOperatorPageHtml, renderOperatorsHubHtml } = require("./operatorTemplate");

const { SITE_ROOT } = require("../siteConfig");
const TOURS_DIR = path.join(SITE_ROOT, "tours");
const POSTS_DIR = path.join(SITE_ROOT, "blog");
const OPERATORS_DIR = path.join(SITE_ROOT, "operators");

// A generated file's name is `<slug>.html`. These two filenames are the
// generic dynamic templates that already live in the same folders — never
// let a tour/post slug collide with them.
const RESERVED_SLUGS = new Set(["tour-detail", "post-detail", "island", "page"]);

function isReservedSlug(slug) {
  return RESERVED_SLUGS.has(slug);
}

function tourFilePath(slug) {
  return path.join(TOURS_DIR, `${slug}.html`);
}
function postFilePath(slug) {
  return path.join(POSTS_DIR, `${slug}.html`);
}

/**
 * Injects any saved Settings → Tracking snippets (Google Tag Manager,
 * Facebook Pixel, etc.) right after the opening <head> and <body> tags.
 * Fetches fresh from the DB every call — an extra cheap local query per
 * page write, simplest way to guarantee every generated page stays in sync
 * with whatever is currently saved.
 */
/**
 * Makes a tracking snippet consent-gated: Google tags (gtag.js / GTM) stay
 * live and follow Consent Mode v2 (CONSENT_DEFAULTS); every other executable
 * <script> (Meta Pixel etc.) becomes <script type="text/plain"
 * data-consent="analytics"> (inert until js/consent.js re-activates it after
 * "Accept"), and <noscript> fallbacks —
 * e.g. GTM's tracking iframe — are dropped, since a no-JS visitor can never
 * give consent. Scripts that already declare a non-JS type (JSON etc.) are
 * left as they are.
 */
function gateForConsent(snippet) {
  return String(snippet || "")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, "")
    .replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (tag, attrs, body) => {
      const type = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i) || [])[1];
      if (type && !/^(text|application)\/(javascript|ecmascript)$|^module$/i.test(type)) return tag;
      // Google tags (gtag.js / GTM) honour Consent Mode v2, set by
      // CONSENT_DEFAULTS below, so they load right away: Google itself keeps
      // them cookieless where consent is denied (EEA/UK/CH by default).
      if (isGoogleTag(attrs, body)) return tag;
      const cleaned = attrs.replace(/\btype\s*=\s*["']?[^"'\s>]+["']?/i, "");
      return `<script type="text/plain" data-consent="analytics"${cleaned}>${body}</script>`;
    });
}

function isGoogleTag(attrs, body) {
  return /googletagmanager\.com\/(gtag\/js|gtm\.js)/i.test(attrs + " " + body) || /^\s*window\.dataLayer\s*=[\s\S]*\bgtag\(\s*['"](js|config)['"]/.test(body);
}

/* Google Consent Mode v2 defaults, written before any tracking snippet.
   Visitors in the EEA, UK and Switzerland start with everything denied
   (Google applies the region by IP); everyone else starts granted, so US
   visits are measured without a click. The banner (js/consent.js) still
   lets anyone reject, and a saved choice or Global Privacy Control
   overrides the default on every page before the tags run. */
const CONSENT_REGIONS = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IS", "IE", "IT", "LV", "LI", "LT", "LU", "MT", "NL", "NO", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "GB", "CH"];
// Inline on purpose: it must run before any tag, without an extra request.
const CONSENT_DEFAULTS = /* check:allow-inline */ `<script>
window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.trvConsentMode=true;
(function(){var d={ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied",analytics_storage:"denied"},g={ad_storage:"granted",ad_user_data:"granted",ad_personalization:"granted",analytics_storage:"granted"},c=null;
try{c=(JSON.parse(localStorage.getItem("trv_consent_v1")||"null")||{}).choice||null}catch(e){}
if(navigator.globalPrivacyControl)c="denied";
gtag("consent","default",Object.assign({wait_for_update:500,region:${JSON.stringify(CONSENT_REGIONS)}},d));
gtag("consent","default",g);
if(c==="denied")gtag("consent","update",d);else if(c==="granted")gtag("consent","update",g);})();
</script>`;

async function injectTracking(html) {
  html = ensureSocialTags(html);
  try {
    const { getTrackingScripts } = require("../routes/settingsRoutes");
    const { headScripts, bodyScripts } = await getTrackingScripts();
    const head = gateForConsent(headScripts).trim();
    const body = gateForConsent(bodyScripts).trim();
    // Function replacers: a "$" inside a snippet must not be read as a replacement pattern.
    if (head || body) html = html.replace("<head>", () => `<head>\n${CONSENT_DEFAULTS}${head ? "\n" + head : ""}`);
    if (body) html = html.replace("<body>", () => `<body>\n${body}`);
    if (head || body) {
      html = html.replace("</body>", () => `<script src="/js/consent.js?v=${assetV()}" defer></script>\n</body>`);
    }
  } catch (err) {
    console.error("[ssr] injectTracking failed (page still written without tracking scripts):", err.message);
  }
  return html;
}

/* ---- Writing pages (E7) ----
   Every page goes through writePage():
   - the page's Page SEO override (if any) is applied before writing, so the
     file is right the first time instead of written and then patched;
   - a page whose HTML hasn't changed is not written at all (saving one tour
     used to rewrite 8+ listing pages every time);
   - writes are async and atomic (temp file + rename), so a visitor or a
     restart in the middle never sees a half-written page. */
async function seoOverrideFor(relPath) {
  try {
    const r = await query(
      `SELECT meta_title, meta_description FROM page_seo WHERE ltrim(file_path, '/') = $1 LIMIT 1`,
      [relPath]
    );
    return r.rows[0] || null;
  } catch (err) {
    return null; // page_seo table missing on an old DB — just write the page
  }
}

async function writePage(outPath, html) {
  const rel = path.relative(SITE_ROOT, outPath).split(path.sep).join("/");
  const seo = await seoOverrideFor(rel);
  if (seo && (seo.meta_title || seo.meta_description)) html = applyMetaTags(html, seo.meta_title, seo.meta_description);
  await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
  try {
    if ((await fs.promises.readFile(outPath, "utf8")) === html) return false; // unchanged
  } catch (err) { /* new file */ }
  const tmp = `${outPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await fs.promises.writeFile(tmp, html, "utf8");
    await fs.promises.rename(tmp, outPath);
  } catch (err) {
    fs.promises.unlink(tmp).catch(() => {});
    throw err;
  }
  return true;
}

async function removeFile(p, what) {
  try {
    await fs.promises.unlink(p);
  } catch (err) {
    if (err.code !== "ENOENT") console.error(`[ssr] Failed to remove ${what}:`, err.message);
  }
}

/**
 * "Similar tours" on a tour page: up to 6 indexable tours from the same island.
 * They are the next ones after this tour in a fixed ring (sorted by tour type,
 * then slug), so tours of the same kind sit side by side, and every indexable
 * tour gets links from the 6 tours before it, not only the popular ones.
 */
const SIMILAR_TOURS = 6;
function pickSimilarTours(slug, islandTours) {
  const ring = islandTours.filter((t) => t.slug === slug || isTourIndexable(t))
    .sort((a, b) => String(a.tourType).localeCompare(String(b.tourType)) || a.slug.localeCompare(b.slug));
  const i = ring.findIndex((t) => t.slug === slug);
  const out = [];
  for (let k = 1; k < ring.length && out.length < SIMILAR_TOURS; k++) {
    const t = ring[((i < 0 ? -1 : i) + k + ring.length) % ring.length];
    if (t.slug !== slug) out.push(t);
  }
  return out;
}

/* ---- Operators (company / venue pages) ----
   Published operators, normalized. An older DB without the table (migration
   006 not applied) simply has none. */
async function loadPublishedOperators() {
  try {
    const r = await query(`SELECT slug, status, updated_at, data FROM operators WHERE status = 'published'`);
    return r.rows.map(normalizeOperator);
  } catch (err) {
    if (err.code !== "42P01") console.error("[ssr] could not load operators:", err.message);
    return [];
  }
}

/** { op, hasPage, siblings } for a tour page, or null. allTours = published tours (public shape). */
function operatorContextFor(tour, operators, allTours) {
  const op = operatorForTour(tour, operators);
  if (!op) return null;
  const mine = toursForOperator(op, allTours, operators);
  return { op, hasPage: hasPage(op), siblings: mine.filter((t) => t.slug !== tour.slug) };
}

function operatorFilePath(slug) {
  return path.join(OPERATORS_DIR, `${slug}.html`);
}

/**
 * Writes every published company/venue page plus the /operators hub, and
 * removes pages of operators that were unpublished or changed type.
 */
async function writeOperatorPages(allTours, operators) {
  operators = operators || (await loadPublishedOperators());
  const entries = [];
  for (const op of operators.filter(hasPage)) {
    const tours = toursForOperator(op, allTours, operators);
    const indexable = isOperatorIndexable(op, tours.length);
    await writePage(operatorFilePath(op.slug), await injectTracking(renderOperatorPageHtml(op, tours, { indexable })));
    entries.push({ op, tourCount: tours.length, indexable });
  }
  const keep = new Set(entries.map((e) => `${e.op.slug}.html`));
  try {
    for (const f of await fs.promises.readdir(OPERATORS_DIR)) {
      if (f.endsWith(".html") && !keep.has(f)) await removeFile(path.join(OPERATORS_DIR, f), `old operator page ${f}`);
    }
  } catch (err) { /* no folder yet */ }
  if (entries.length) await writePage(path.join(SITE_ROOT, "operators.html"), await injectTracking(renderOperatorsHubHtml(entries)));
  else await removeFile(path.join(SITE_ROOT, "operators.html"), "operators hub");
  return entries;
}

/**
 * After an operator is saved or (un)published: its page, the hub and the pages
 * of every tour it covers (company strip, breadcrumb, "More from").
 */
async function regenerateOperator(slug) {
  const errors = [];
  try {
    await ensureSiteInfo();
    const tr = await query(`SELECT slug, status, island, price_from, data FROM tours WHERE status = 'published'`);
    const allTours = tr.rows.map(toPublicShape);
    const operators = await loadPublishedOperators();
    await writeOperatorPages(allTours, operators);
    let row = null;
    try { row = (await query(`SELECT slug, status, updated_at, data FROM operators WHERE slug = $1`, [slug])).rows[0]; } catch (e) { /* table missing */ }
    const op = row ? normalizeOperator(row) : null;
    const byOp = op ? toursForOperator(op, allTours, [op, ...operators.filter((o) => o.slug !== op.slug)]).map((t) => t.slug) : [];
    for (const r of tr.rows.filter((x) => byOp.includes(x.slug))) {
      const g = await generateTourFile(r, { operators, allTours });
      if (g && !g.ok) errors.push(g.error);
    }
    return { ok: errors.length === 0, errors, tourPages: byOp.length };
  } catch (err) {
    console.error("[ssr] regenerateOperator failed:", err.message);
    return { ok: false, errors: [`Operator pages could not be rebuilt: ${err.message}`] };
  }
}

/** Published articles in the public shape. */
async function loadPublishedPosts() {
  const r = await query(`SELECT slug, category, island_tag, content_format, published_at, updated_at, data FROM posts WHERE status = 'published'`);
  return r.rows.map(toPostPublicShape);
}

/** Every tour page. Returns the list of errors. */
async function writeAllTourPages(tourRows, preload) {
  const errors = [];
  for (const row of tourRows) {
    const r = await generateTourFile(row, preload);
    if (r && !r.ok) errors.push(r.error);
  }
  return errors;
}

/* Tour pages link to articles, so they are rewritten when an article is
   published, renamed, moved to another island or taken down, and only then.
   Compared with the previous rebuild; a restarted server does it once. */
let lastGuidesKey = null;
function guidesKey(posts) {
  return JSON.stringify(posts.map((p) => [p.slug, p.title, p.topic, p.category]).sort((a, b) => a[0].localeCompare(b[0])));
}
async function refreshTourPagesIfGuidesChanged(allTours, allPosts) {
  const key = guidesKey(allPosts);
  if (key === lastGuidesKey) return [];
  const r = await query(`SELECT slug, status, island, price_from, data FROM tours WHERE status = 'published'`);
  const errors = await writeAllTourPages(r.rows, { operators: await loadPublishedOperators(), allTours, allPosts });
  if (!errors.length) lastGuidesKey = key;
  return errors;
}

/** Writes/updates the static file for a published tour. No-ops silently if SITE_ROOT isn't configured yet.
 *  `preload` ({ operators, allTours, allPosts }) lets a full rebuild skip the per-tour queries. */
async function generateTourFile(tourRow, preload) {
  await ensureSiteInfo();
  if (isReservedSlug(tourRow.slug)) {
    console.error(`[ssr] Refusing to generate a tour file for reserved slug "${tourRow.slug}".`);
    return { ok: false, error: `"${tourRow.slug}" is a reserved name — page not generated.` };
  }
  try {
    const tour = toPublicShape(tourRow);

    let similar = [];
    try {
      const result = await query(
        `SELECT slug, island, price_from, data FROM tours WHERE status = 'published' AND island = $1`,
        [tourRow.island]
      );
      similar = pickSimilarTours(tourRow.slug, result.rows.map(toPublicShape));
    } catch (err) {
      console.error("[ssr] Could not load similar tours:", err.message);
    }

    let opCtx = null;
    try {
      const operators = preload ? preload.operators : await loadPublishedOperators();
      if (operators.length && operatorForTour(tour, operators)) {
        const allTours = preload ? preload.allTours
          : (await query(`SELECT slug, island, price_from, data FROM tours WHERE status = 'published'`)).rows.map(toPublicShape);
        opCtx = operatorContextFor(tour, operators, allTours);
      }
    } catch (err) {
      console.error("[ssr] Could not load the tour's operator:", err.message);
    }

    let guides = [];
    try {
      guides = pickGuidesForTour(tour, (preload && preload.allPosts) || await loadPublishedPosts());
    } catch (err) {
      console.error("[ssr] Could not load guides:", err.message);
    }

    let html = renderTourPageHtml(tour, similar, opCtx, guides);
    html = await injectTracking(html);
    await writePage(tourFilePath(tourRow.slug), html);
    return { ok: true };
  } catch (err) {
    console.error(`[ssr] Failed to generate tour page for "${tourRow.slug}":`, err.message);
    return { ok: false, error: `Tour page "${tourRow.slug}" could not be written: ${err.message}` };
  }
}

function removeTourFile(slug) {
  return removeFile(tourFilePath(slug), `tour page for "${slug}"`);
}

/** Writes/updates the static file for a published post. */
async function generatePostFile(postRow) {
  await ensureSiteInfo();
  if (isReservedSlug(postRow.slug)) {
    console.error(`[ssr] Refusing to generate a post file for reserved slug "${postRow.slug}".`);
    return;
  }
  try {
    const post = toPostPublicShape(postRow);

    let relatedTour = null;
    if (post.relatedTourSlug) {
      try {
        const result = await query(
          `SELECT slug, island, price_from, data FROM tours WHERE status = 'published' AND slug = $1 LIMIT 1`,
          [post.relatedTourSlug]
        );
        if (result.rows[0]) relatedTour = toPublicShape(result.rows[0]);
      } catch (err) {
        console.error("[ssr] Could not load related tour:", err.message);
      }
    }

    let author = null;
    if (post.authorSlug) {
      try {
        const result = await query(`SELECT slug, data FROM authors WHERE slug = $1 LIMIT 1`, [post.authorSlug]);
        if (result.rows[0]) {
          author = { slug: result.rows[0].slug, ...(result.rows[0].data || {}) };
          const countResult = await query(
            `SELECT count(*)::int AS n FROM posts WHERE status = 'published' AND data->>'authorSlug' = $1`,
            [post.authorSlug]
          );
          author.postCount = countResult.rows[0].n;
        }
      } catch (err) {
        console.error("[ssr] Could not load author:", err.message);
      }
    }

    let relatedPosts = [];
    try {
      // Smarter than plain "most recent": same category + same island tag
      // scores highest, then same category, then same island, then just
      // recency as the fallback — so "Read Next" actually relates.
      const result = await query(
        `SELECT slug, category, island_tag, content_format, published_at, updated_at, data,
           (CASE WHEN category = $2 AND category IS NOT NULL THEN 2 ELSE 0 END +
            CASE WHEN island_tag = $3 AND island_tag IS NOT NULL THEN 1 ELSE 0 END) AS relevance
         FROM posts WHERE status = 'published' AND slug != $1
         ORDER BY relevance DESC, updated_at DESC LIMIT 3`,
        [postRow.slug, postRow.category, postRow.island_tag]
      );
      relatedPosts = result.rows.map(toPostPublicShape);
    } catch (err) {
      console.error("[ssr] Could not load related posts:", err.message);
    }

    let html = renderPostPageHtml(post, relatedTour, relatedPosts, author);
    html = await injectTracking(html);
    await writePage(postFilePath(postRow.slug), html);
    return { ok: true };
  } catch (err) {
    console.error(`[ssr] Failed to generate post page for "${postRow.slug}":`, err.message);
    return { ok: false, error: `Article page "${postRow.slug}" could not be written: ${err.message}` };
  }
}

function removePostFile(slug) {
  return removeFile(postFilePath(slug), `article page for "${slug}"`);
}

/* ============================================================
   Listing / hub pages — regenerated wholesale (queries are cheap
   at this scale) any time a tour or post is published/unpublished.
   ============================================================ */
/**
 * Hand-written pages (admin/pages/*.html → SITE_ROOT). They're build output now,
 * not tracked in git, so Page SEO edits on the server can never block a
 * `git pull` again. Returns the list of files written.
 */
async function generateStaticPages(allTours, allPosts) {
  const written = [];
  const toursBySlug = {};
  (allTours || []).forEach((t) => { toursBySlug[t.slug] = t; });
  const walk = async (dir) => (await Promise.all((await fs.promises.readdir(dir, { withFileTypes: true })).map((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : (e.name.endsWith(".html") ? [path.join(dir, e.name)] : [])))).flat();
  let sources = [];
  try { sources = await walk(PAGES_DIR); } catch (err) { console.error("[ssr] no pages directory:", err.message); return written; }
  for (const file of sources) {
    try {
      const page = parsePageSource(await fs.promises.readFile(file, "utf8"));
      const html = await injectTracking(renderStaticPage(page, { toursBySlug, posts: allPosts || [] }));
      await writePage(path.join(SITE_ROOT, page.output), html);
      written.push(page.output);
    } catch (err) {
      console.error(`[ssr] static page ${path.relative(PAGES_DIR, file)} failed:`, err.message);
      generationErrors.push(`Page ${path.relative(PAGES_DIR, file)}: ${err.message}`);
    }
  }
  return written;
}

// Errors collected during the current regenerateListingPages() run.
let generationErrors = [];

/**
 * Rebuilds home, /tours (+ pages), /blog, /destinations, island pages and the
 * hand-written pages. Returns { ok, errors } so callers can tell the admin
 * when something couldn't be written (B5) instead of failing silently.
 */
/* Saving several tours quickly used to start several full rebuilds at the
   same time. Now only one runs; requests that arrive meanwhile share ONE
   follow-up rebuild, which starts when the current one finishes (so their
   changes are always included). */
let regenRunning = null;
let regenQueued = null;
function regenerateListingPages() {
  if (!regenRunning) {
    regenRunning = rebuildListingPages().finally(() => { regenRunning = null; });
    return regenRunning;
  }
  if (!regenQueued) {
    regenQueued = regenRunning.then(() => {
      regenQueued = null;
      return regenerateListingPages();
    });
  }
  return regenQueued;
}

async function rebuildListingPages() {
  generationErrors = [];
  try {
    await ensureSiteInfo();

    let allTours = [];
    let allPosts = [];
    let postsLoaded = false;
    try {
      const toursResult = await query(`SELECT slug, island, price_from, data FROM tours WHERE status = 'published'`);
      allTours = toursResult.rows.map(toPublicShape);
    } catch (err) {
      console.error("[ssr] regenerateListingPages: could not load tours:", err.message);
    }
    try {
      const postsResult = await query(
        `SELECT slug, category, island_tag, content_format, published_at, updated_at, data FROM posts WHERE status = 'published'`
      );
      allPosts = postsResult.rows.map(toPostPublicShape);
      postsLoaded = true;
    } catch (err) {
      console.error("[ssr] regenerateListingPages: could not load posts:", err.message);
    }

    // Blog tabs follow Admin → Categories (active ones, in the same order).
    let blogCategories = null;
    try {
      const catResult = await query(`SELECT name FROM categories WHERE status = 'active' ORDER BY name ASC`);
      blogCategories = catResult.rows.map((r) => r.name);
    } catch (err) {
      console.error("[ssr] regenerateListingPages: could not load categories (using defaults):", err.message);
    }

    let blogTopics = null;
    try {
      const topicResult = await query(`SELECT name FROM topics WHERE status = 'active' ORDER BY name ASC`);
      blogTopics = topicResult.rows.map((r) => r.name);
    } catch (err) {
      console.error("[ssr] regenerateListingPages: could not load topics (run npm run migrate):", err.message);
    }

    const islandCounts = {};
    allTours.forEach((t) => { islandCounts[t.island] = (islandCounts[t.island] || 0) + 1; });

    // Destinations admin content (intro text + hero photo) — falls back to
    // the static defaults in ./islands.js for any island not yet edited
    // (or if the "destinations" table doesn't exist yet on an older DB).
    let destinationsBySlug = {};
    try {
      const destResult = await query(`SELECT slug, data FROM destinations`);
      destResult.rows.forEach((row) => { destinationsBySlug[row.slug] = row.data || {}; });
    } catch (err) {
      console.error("[ssr] regenerateListingPages: could not load destinations (using defaults):", err.message);
    }

    await writePage(path.join(SITE_ROOT, "tours.html"), await injectTracking(renderToursIndexHtml(allTours, 1)));
    // /tours/page/2, /tours/page/3 … — pages past the current count are removed
    // so a shrinking tour list never leaves stale pages behind.
    const pagesDir = path.join(TOURS_DIR, "page");
    const totalTourPages = Math.ceil(allTours.length / TOURS_PER_PAGE);
    for (let n = 2; n <= totalTourPages; n++) {
      await writePage(path.join(pagesDir, `${n}.html`), await injectTracking(renderToursIndexHtml(allTours, n)));
    }
    try {
      for (const f of await fs.promises.readdir(pagesDir)) {
        const n = parseInt(f, 10);
        if (!(n >= 2 && n <= totalTourPages && f === `${n}.html`)) await removeFile(path.join(pagesDir, f), `old listing page ${f}`);
      }
    } catch (err) { /* no page folder yet */ }
    await writePage(path.join(SITE_ROOT, "blog.html"), await injectTracking(renderBlogIndexHtml(allPosts, allPosts.filter((p) => p.featuredPillar), blogCategories, blogTopics)));
    await writePage(path.join(SITE_ROOT, "destinations.html"), await injectTracking(renderDestinationsHubHtml(islandCounts, destinationsBySlug)));
    await writePage(path.join(SITE_ROOT, "index.html"), await injectTracking(renderHomeHtml(allTours, allPosts, islandCounts, destinationsBySlug)));
    for (const isl of ISLANDS) {
      const html = await injectTracking(renderIslandPageHtml(isl.slug, allTours, allPosts, destinationsBySlug[isl.slug]));
      await writePage(path.join(SITE_ROOT, "destinations", `${isl.slug}.html`), html);
    }

    await writeOperatorPages(allTours);
    // Not after a failed query: an empty list would strip the links from every tour page.
    if (postsLoaded) generationErrors.push(...await refreshTourPagesIfGuidesChanged(allTours, allPosts));
    await generateStaticPages(allTours, allPosts);
    // Page SEO overrides are applied inside writePage().
  } catch (err) {
    console.error("[ssr] regenerateListingPages failed:", err.message);
    generationErrors.push(`Listing pages could not be rebuilt: ${err.message}`);
  }
  return { ok: generationErrors.length === 0, errors: generationErrors.slice() };
}

/**
 * Full site regeneration — every published tour + post + all listing pages.
 * Same work as `npm run regenerate-all`, callable from within the running
 * server (used by Settings → Tracking so a saved snippet applies everywhere
 * immediately, without needing to SSH in and run the script by hand).
 */
async function regenerateAllPages() {
  const errors = [];
  const toursResult = await query(`SELECT slug, status, island, price_from, data FROM tours WHERE status = 'published'`);
  const preload = { operators: await loadPublishedOperators(), allTours: toursResult.rows.map(toPublicShape), allPosts: await loadPublishedPosts() };
  const tourErrors = await writeAllTourPages(toursResult.rows, preload);
  errors.push(...tourErrors);
  if (!tourErrors.length) lastGuidesKey = guidesKey(preload.allPosts); // the listing rebuild below needn't repeat it
  const postsResult = await query(
    `SELECT slug, status, category, island_tag, content_format, published_at, updated_at, data FROM posts WHERE status = 'published'`
  );
  for (const row of postsResult.rows) {
    const r = await generatePostFile(row);
    if (r && !r.ok) errors.push(r.error);
  }
  const listing = await regenerateListingPages();
  errors.push(...listing.errors);
  return { ok: errors.length === 0, errors, tours: toursResult.rows.length, posts: postsResult.rows.length };
}

/** Resolves once no listing rebuild is running or queued (used by the graceful shutdown). */
async function whenIdle() {
  while (regenRunning || regenQueued) {
    await (regenQueued || regenRunning).catch(() => {});
  }
}

module.exports = {
  whenIdle,
  generateTourFile, removeTourFile, generatePostFile, removePostFile,
  isReservedSlug, regenerateListingPages, regenerateAllPages, generateStaticPages, SITE_ROOT,
  regenerateOperator, writeOperatorPages, operatorContextFor, loadPublishedOperators,
  gateForConsent, CONSENT_DEFAULTS, pickSimilarTours,
};
