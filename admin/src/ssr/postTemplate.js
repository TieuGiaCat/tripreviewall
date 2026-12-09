const { esc } = require("../utils");
const { headBoilerplate, scriptTags, siteHeader, siteFooter } = require("./layout");
const { imgUrl, jsonLdScript, coverImg, preloadImg, PUBLISHER_LD, absUrl } = require("./sharedHtml");
const { sanitizeHtml } = require("../lib/sanitizeHtml");
const { ratingCountLabel } = require("../lib/tourRating");

/** "4.8★ · 1,234 on TripAdvisor" — empty when the tour has no collected rating. */
function ratingText(tour) {
  if (!(tour.aggregatedRating > 0)) return "";
  const label = ratingCountLabel({ rating: tour.aggregatedRating, count: tour.reviewCountTotal, source: tour.ratingSource });
  return `${Number(tour.aggregatedRating).toFixed(1)}★${label ? ` · ${label}` : ""}`;
}

const { SITE_URL } = require("../siteConfig");

function fmtDate(d) {
  if (!d) return "";
  const date = new Date(d);
  if (isNaN(date)) return String(d).slice(0, 10);
  return date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function inlineTourCardHtml(tour) {
  if (!tour) return "";
  const img = tour.gallery && tour.gallery[0];
  return `
    <div class="inline-tour-card">
      <div class="inline-tour-img" style="background:linear-gradient(135deg,#5C8A72,#0B3B4F);">${coverImg(img, { widths: [400, 800], sizes: "(min-width: 640px) 200px, 100vw", alt: tour.title })}</div>
      <div style="flex:1;">
        <div class="inline-tour-eyebrow">Featured Tour</div>
        <h3 class="inline-tour-title">${esc(tour.title)}</h3>
        ${ratingText(tour) ? `<div class="inline-tour-rating">${esc(ratingText(tour))}</div>` : ""}
        <div class="inline-tour-diff">${esc(tour.company)} — ${esc(tour.duration)}, ${esc((tour.tourType || "").toLowerCase())}.</div>
        <div class="inline-tour-footer">
          <span class="inline-tour-price">${tour.priceFrom != null ? `From $${esc(tour.priceFrom)}` : "Price on request"}</span>
          <a href="/tours/${esc(tour.slug)}" class="btn btn-primary">View tour &amp; reviews</a>
        </div>
        <p class="inline-tour-disclosure">Booking links on the tour page are affiliate links — Tripreviewall may earn a commission at no extra cost to you.</p>
      </div>
    </div>`;
}

/** Inner card markup — also used by hand-written pages via {{sidebarTourCard:slug}}. */
function sidebarTourCardInner(tour) {
  if (!tour) return "";
  const img = tour.gallery && tour.gallery[0];
  return `
        <div class="sidebar-affiliate-label">Featured Tour</div>
        <div class="sidebar-affiliate-img" style="background:linear-gradient(135deg,#5C8A72,#0B3B4F);">${coverImg(img, { widths: [400, 800], sizes: "300px", alt: tour.title })}</div>
        <h4 class="sidebar-affiliate-title">${esc(tour.title)}</h4>
        ${ratingText(tour) ? `<div style="font-size:var(--text-meta);">${esc(ratingText(tour))}</div>` : ""}
        <ul class="sidebar-affiliate-bullets">
          <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>${esc(tour.duration)}</li>
          <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>${esc(tour.tourType)}</li>
          <li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>${esc(tour.island)}</li>
        </ul>
        <div class="sidebar-affiliate-price">${tour.priceFrom != null ? `From $${esc(tour.priceFrom)}/person` : "Price on request"}</div>
        <a href="/tours/${esc(tour.slug)}" class="btn btn-primary btn-full">View tour &amp; reviews</a>
        <p class="inline-tour-disclosure">Booking links on the tour page are affiliate links — Tripreviewall may earn a commission at no extra cost to you.</p>`;
}

/**
 * Phones/tablets: the featured tour becomes a sticky bar at the bottom of the
 * screen — the same bar as on a tour page, but the button opens the tour
 * (with its reviews) instead of booking straight away.
 */
function mobileTourBarHtml(tour) {
  if (!tour) return "";
  const img = tour.gallery && tour.gallery[0];
  return `
<div class="article-tour-bar" role="complementary" aria-label="Featured tour">
  <a class="article-tour-bar-info" href="/tours/${esc(tour.slug)}">
    ${img ? `<img src="${esc(imgUrl(img, 160))}" width="48" height="48" alt="" loading="lazy" decoding="async">` : ""}
    <span class="article-tour-bar-text">
      <span class="article-tour-bar-title">${esc(tour.title)}</span>
      <span class="article-tour-bar-meta">${tour.priceFrom != null ? `From <strong>$${esc(tour.priceFrom)}</strong>` : "Price on request"}${tour.aggregatedRating > 0 ? ` · ${Number(tour.aggregatedRating).toFixed(1)}★` : ""}</span>
    </span>
  </a>
  <a href="/tours/${esc(tour.slug)}" class="btn btn-primary">View tour &amp; reviews</a>
</div>`;
}

function sidebarTourCardHtml(tour) {
  if (!tour) return "";
  return `
    <aside class="article-sidebar-col">
      <div class="sidebar-affiliate-card">${sidebarTourCardInner(tour)}
      </div>
    </aside>`;
}

function relatedArticlesHtml(related) {
  if (related.length === 0) return `<p style="color:var(--color-text-muted);">More articles coming soon.</p>`;
  return related.map((p) => `
    <a href="/blog/${esc(p.slug)}" class="blog-card">
      <div class="blog-card-image" style="background:linear-gradient(135deg,#0B3B4F,#5C8A72);">${coverImg(p.featuredImage, { sizes: "(min-width: 1024px) 380px, (min-width: 640px) 50vw, 100vw" })}</div>
      <div class="blog-card-body">
        <div class="blog-card-cat">${esc(p.category || "")}</div>
        <h3 class="blog-card-title">${esc(p.title)}</h3>
        <div class="blog-card-meta">${fmtDate(p.updatedAt)}${p.readTime ? " · " + p.readTime + " min read" : ""}</div>
      </div>
    </a>`).join("");
}

function injectTOC(bodyHtml) {
  const headings = [];
  let idx = 0;
  const processedBody = bodyHtml.replace(/<h([23])([^>]*)>([\s\S]*?)<\/h\1>/gi, (match, level, attrs, text) => {
    idx++;
    const id = `toc-${idx}`;
    const plainText = text.replace(/<[^>]+>/g, "").trim();
    // FAQ questions get anchors but aren't listed in the table of contents.
    if (plainText && !/class="[^"]*faq-q/.test(attrs || "")) headings.push({ level: Number(level), id, text: plainText });
    const cleanAttrs = (attrs || "").replace(/\sid="[^"]*"/i, "");
    return `<h${level}${cleanAttrs} id="${id}">${text}</h${level}>`;
  });
  return { processedBody, headings };
}

/** "In this guide" box. Long articles list only the H2 sections so the box stays short. */
function tocHtml(headings) {
  if (headings.length < 2) return ""; // not worth a TOC box for 0-1 headings
  const list = headings.length > 14 ? headings.filter((h) => h.level === 2) : headings;
  if (list.length < 2) return "";
  return `
    <details class="toc-guide"${list.length <= 10 ? " open" : ""}>
      <summary>In this guide <span class="visually-hidden">(${list.length} sections)</span></summary>
      <ol>
        ${list.map((h) => `<li${h.level === 3 ? ' class="toc-sub"' : ""}><a href="#${h.id}">${esc(h.text)}</a></li>`).join("")}
      </ol>
    </details>`;
}

/** Links the writer left without an address (Word import: "#needs-link") show as plain text. */
function unwrapEmptyLinks(html) {
  return String(html || "").replace(/<a\b[^>]*\bhref\s*=\s*["'](?:#needs-link|about:blank|#|)["'][^>]*>([\s\S]*?)<\/a>/gi, "$1");
}

function jsonLd(post, relatedTour, canonicalUrl) {
  // D7: image, mainEntityOfPage and publisher.logo are what Google's Article
  // rich result looks for. Falls back to the branded share image.
  const article = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: post.title,
    description: (post.metaDescription || post.excerpt || "").slice(0, 300) || undefined,
    image: [post.featuredImage ? `${absUrl(imgUrl(post.featuredImage, 1200))}` : `${SITE_URL}/og-default.jpg`],
    datePublished: post.publishedAt,
    dateModified: post.updatedAt || post.publishedAt,
    mainEntityOfPage: { "@type": "WebPage", "@id": canonicalUrl },
    author: { "@type": "Person", name: post.author || "Tripreviewall Editorial Team" },
    publisher: PUBLISHER_LD,
  };
  const breadcrumb = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
      { "@type": "ListItem", position: 2, name: "Blog", item: `${SITE_URL}/blog` },
      { "@type": "ListItem", position: 3, name: post.title },
    ],
  };
  const scripts = [
    jsonLdScript(article),
    jsonLdScript(breadcrumb),
  ];

  // No Review schema: the only rating available is the tour's aggregate from
  // other booking sites, and Google's review-snippet policy forbids marking
  // that up as a review (it also produced 'Invalid object type' errors).

  return scripts.join("\n");
}

/**
 * Renders the full static Blog Post page HTML.
 * `relatedTour` — the tour object for post.relatedTourSlug, or null.
 * `relatedPosts` — up to 3 other published posts, already fetched by the caller.
 */
function renderPostPageHtml(post, relatedTour, relatedPosts, author) {
  // Override only if it's a real https URL; escaped wherever it's printed.
  const canonicalRaw = /^https:\/\/[^\s"'<>]+$/.test(post.canonicalUrl || "") ? post.canonicalUrl : `${SITE_URL}/blog/${post.slug}`;
  const canonical = esc(canonicalRaw);
  const metaTitle = post.metaTitle || post.title;
  const metaDesc = (post.metaDescription || post.excerpt || post.title).slice(0, 155);
  // Body is editor HTML — rebuilt through an allow-list so no script/handler
  // pasted into the editor can ever reach the public page.
  const { processedBody, headings } = injectTOC(sanitizeHtml(unwrapEmptyLinks(post.body || "")));

  const tags = [];
  if (post.category) tags.push(`<a class="tag-pill tag-category" href="/blog?category=${encodeURIComponent(post.category)}">${esc(post.category)}</a>`);
  const topic = post.topic || post.island;
  if (topic) tags.push(`<a class="tag-pill tag-island" href="/blog?topic=${encodeURIComponent(topic)}">${esc(topic)}</a>`);

  const metaParts = [];
  if (post.author) metaParts.push(`<span class="author-name">${esc(post.author)}</span>`);
  if (post.publishedAt) metaParts.push(`<span>Published ${fmtDate(post.publishedAt)}</span>`);
  if (post.updatedAt && post.publishedAt && fmtDate(post.updatedAt) !== fmtDate(post.publishedAt)) {
    metaParts.push(`<span class="updated">Updated ${fmtDate(post.updatedAt)}</span>`);
  }
  if (post.readTime) metaParts.push(`<span>${post.readTime} min read</span>`);

  const internalLinks = [];
  if (post.island && ["Oahu", "Maui", "Kauai", "Big Island"].includes(post.island)) {
    internalLinks.push(`<a href="/destinations/${post.island.toLowerCase().replace(" ", "-")}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>
      More ${esc(post.island)} guides</a>`);
  }
  if (relatedTour) {
    internalLinks.push(`<a href="/tours/${esc(relatedTour.slug)}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>
      See tour details & availability</a>`);
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(metaTitle)} | Tripreviewall</title>
<meta name="description" content="${esc(metaDesc)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(metaTitle)}">
<meta property="og:description" content="${esc(metaDesc)}">
${post.featuredImage ? `<meta property="og:image" content="${esc(absUrl(imgUrl(post.featuredImage, 1200)))}">` : ""}
<meta property="og:url" content="${canonical}">
<meta property="og:site_name" content="Tripreviewall">
<meta property="article:published_time" content="${esc(String(post.publishedAt || ""))}">
<meta property="article:modified_time" content="${esc(String(post.updatedAt || ""))}">
${post.author ? `<meta property="article:author" content="${esc(post.author)}">` : ""}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(metaTitle)}">
<meta name="twitter:description" content="${esc(metaDesc)}">
${post.featuredImage ? `<meta name="twitter:image" content="${esc(absUrl(imgUrl(post.featuredImage, 1200)))}">` : ""}
${jsonLd(post, relatedTour, canonicalRaw)}
${preloadImg(post.featuredImage, { sizes: "(min-width: 1280px) 1200px, 100vw" })}
${headBoilerplate(["blog-detail"])}
</head>
<body>

${siteHeader()}

<main id="main">
  <div class="container">
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="/">Home</a><span class="sep">/</span>
      <a href="/blog">Blog</a><span class="sep">/</span>
      <span class="current">${esc(post.title)}</span>
    </nav>

    <div class="article-header">
      <div class="article-tags">${tags.join("")}</div>
      <h1 class="article-headline">${esc(post.title)}</h1>
      <div class="article-meta-row">${metaParts.join('<span class="meta-sep" aria-hidden="true">·</span>')}</div>
      <hr class="article-divider">
    </div>

    ${post.disclosureText ? `
    <div class="disclosure-banner">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
      <span>${esc(post.disclosureText)}</span>
    </div>` : ""}

    ${post.featuredImage ? `<div class="article-hero-img">${coverImg(post.featuredImage, { widths: [800, 1200, 1600], sizes: "(min-width: 1280px) 1200px, 100vw", alt: post.title, eager: true })}</div><p class="article-hero-caption">Photo: Operator</p>` : ""}

    <div class="article-body-grid">
      <div class="article-body-main">
        ${tocHtml(headings)}
        <div class="article-prose" data-post-slug="${esc(post.slug)}">${processedBody}</div>

        ${inlineTourCardHtml(relatedTour)}

        ${(author || post.author || post.island || relatedTour) ? `
        <div class="author-box">
          ${author ? `
          <div class="author-card">
            <div class="author-photo">${coverImg(author.photoUrl, { widths: [160], sizes: "64px", alt: author.name || "" })}</div>
            <div>
              <p class="author-name">${esc(author.name)}</p>
              ${author.roleTitle ? `<p class="author-role">${esc(author.roleTitle)}</p>` : ""}
              ${author.experienceStatement ? `<p class="author-experience">${esc(author.experienceStatement)}</p>` : ""}
              ${author.statsLine ? `<p class="author-stats">${esc(author.statsLine)}</p>` : ""}
              ${author.postCount != null ? `<p class="author-stats">${author.postCount} article${author.postCount === 1 ? "" : "s"} published on Tripreviewall</p>` : ""}
              ${/^https?:\/\//i.test(author.profileLink || "") ? `<a class="author-profile-link" href="${esc(author.profileLink)}" rel="noopener">Full profile →</a>` : ""}
            </div>
          </div>` : `
          <div class="author-card"${post.author ? "" : ' style="display:none;"'}>
            <div class="author-photo"></div>
            <div>
              <p class="author-name">${esc(post.author || "")}</p>
              <p class="author-role">Tripreviewall Editorial Team</p>
            </div>
          </div>`}
          ${internalLinks.length > 0 ? `<div class="internal-links-box">${internalLinks.join("")}</div>` : ""}
        </div>` : ""}
      </div>

      ${sidebarTourCardHtml(relatedTour)}
    </div>

    <section class="section" style="padding-top:0;">
      <h2 class="detail-section-title">Read Next</h2>
      <div class="blog-grid">${relatedArticlesHtml(relatedPosts)}</div>
    </section>
  </div>
</main>

${siteFooter()}

${mobileTourBarHtml(relatedTour)}
${scriptTags(["main", "article"])}
</body>
</html>`;
}

module.exports = { renderPostPageHtml, inlineTourCardHtml, sidebarTourCardInner, relatedArticlesHtml };
