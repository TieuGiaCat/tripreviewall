/**
 * Operator (company / venue) page: /operators/<slug>, and the /operators hub.
 *
 * Built for people who searched the company's name ("holo holo charters"):
 * who the company is, its company-wide ratings with sources and dates, what
 * reviewers praise and complain about across all its tours (1★ included), a
 * side-by-side table of its tours, "which tour should you book", policies, FAQ.
 * Every tour links back here (tourTemplate.js operator strip + breadcrumb).
 * Data: src/lib/operators.js (normalizeOperator).
 */
const { esc } = require("../utils");
const { headBoilerplate, scriptTags, siteHeader, siteFooter } = require("./layout");
const { fmtPrice, starsRowHtml, tourCardHtml, imgUrl, imgSrcset, jsonLdScript, absUrl } = require("./sharedHtml");
const { SITE_URL } = require("../siteConfig");
const tc = require("./tourContent");
const { trackingUrl, bookingOptions } = require("./tourLinks");
const { isCompanyWideRating } = require("../lib/operators");
const { currentSiteInfo } = require("../lib/siteInfo");

const HERO_WIDTHS = [400, 800, 1200, 1600];
const ISLAND_SLUG = { Oahu: "oahu", Maui: "maui", Kauai: "kauai", "Big Island": "big-island" };

function paragraphs(text) {
  return String(text || "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p class="detail-body-text">${esc(p).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")}</p>`).join("");
}

function operatorUrl(op) { return `${SITE_URL}/operators/${op.slug}`; }

function pageTitle(op) {
  const t = (op.seo && op.seo.metaTitle) || `${op.name} reviews: which tour to book`;
  return /tripreviewall\s*$/i.test(t) ? t : `${t} | Tripreviewall`;
}

function metaDescription(op, tours) {
  if (op.seo && op.seo.metaDescription) return op.seo.metaDescription.slice(0, 155);
  const r = op.ratings[0];
  const bits = [`Honest ${op.name} reviews`];
  if (r && r.rating != null) bits.push(`${Number(r.rating).toFixed(1)} on ${r.platform}${r.count ? ` from ${Number(r.count).toLocaleString("en-US")} reviews` : ""}`);
  if (tours.length) bits.push(`${tours.length} tours compared, the good and the bad`);
  return bits.join(": ").slice(0, 155);
}

/* ---------- blocks ---------- */
function ratingsHtml(op) {
  if (!op.ratings.length) return "";
  return `
      <div class="source-cards operator-ratings">
        ${op.ratings.map((r) => `
        <div class="source-card">
          <div class="source-card-name">${r.sourceUrl && /^https?:\/\//.test(r.sourceUrl) ? `<a href="${esc(r.sourceUrl)}" target="_blank" rel="noopener nofollow">${esc(r.platform)}</a>` : esc(r.platform)}</div>
          ${r.rating != null ? `${starsRowHtml(Number(r.rating))}<div class="source-card-score tabular">${Number(r.rating).toFixed(1)}</div>` : ""}
          <div class="source-card-count tabular">${r.count != null ? `${Number(r.count).toLocaleString("en-US")} reviews` : "review count not shown"}${r.asOf ? ` · checked ${esc(r.asOf)}` : ""}</div>
        </div>`).join("")}
      </div>
      <p class="freshness-note">Company-wide scores: they cover every tour ${esc(op.name)} runs, not one trip. Each tour page shows that tour's own reviews.</p>`;
}

function factsHtml(op) {
  if (!op.facts.length) return "";
  return `<dl class="operator-facts">${op.facts.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(f.value)}</dd></div>`).join("")}</dl>`;
}

function noteFor(op, slug) { return op.tours.find((t) => t.slug === slug) || {}; }

/** Side-by-side table of the operator's tours. */
function compareTableHtml(op, tours) {
  if (tours.length < 2) return "";
  const cols = op.compareColumns.filter((c) => tours.some((t) => (noteFor(op, t.slug).compare || {})[c.key]));
  const anyBestFor = tours.some((t) => noteFor(op, t.slug).bestFor);
  const rating = (t) => {
    if (!(t.aggregatedRating > 0) || isCompanyWideRating(t, op)) return "—";
    return `${Number(t.aggregatedRating).toFixed(1)}${t.reviewCountTotal ? ` <span class="muted">(${Number(t.reviewCountTotal).toLocaleString("en-US")})</span>` : ""}`;
  };
  const showRating = tours.some((t) => rating(t) !== "—");
  return `
    <section class="detail-section" id="compare">
      <h2 class="detail-section-title">Compare the ${tours.length} ${esc(op.name)} tours</h2>
      <div class="table-scroll">
        <table class="comparison-table operator-compare">
          <caption class="visually-hidden">${esc(op.name)} tours side by side</caption>
          <thead><tr>
            <th scope="col">Tour</th><th scope="col">From</th><th scope="col">Duration</th>
            ${cols.map((c) => `<th scope="col">${esc(c.label)}</th>`).join("")}
            ${showRating ? `<th scope="col">Tour rating</th>` : ""}
            ${anyBestFor ? `<th scope="col">Best for</th>` : ""}
          </tr></thead>
          <tbody>
            ${tours.map((t) => {
              const n = noteFor(op, t.slug);
              return `<tr>
              <th scope="row"><a href="/tours/${esc(t.slug)}">${esc(t.title)}</a></th>
              <td class="tabular">${t.priceFrom != null ? "$" + esc(t.priceFrom) : "On request"}</td>
              <td>${esc(t.duration || "—")}</td>
              ${cols.map((c) => `<td>${esc((n.compare || {})[c.key] || "—")}</td>`).join("")}
              ${showRating ? `<td class="tabular">${rating(t)}</td>` : ""}
              ${anyBestFor ? `<td>${esc(n.bestFor || "")}</td>` : ""}
            </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
      <p class="freshness-note">Prices are the operator's adult "from" prices when we last checked. Live prices and open dates are on the booking page.</p>
    </section>`;
}

function chooserHtml(op, tours) {
  const bySlug = Object.fromEntries(tours.map((t) => [t.slug, t]));
  const items = op.chooser.filter((c) => bySlug[c.tourSlug]);
  if (!items.length) return "";
  const arrow = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>`;
  return `
    <section class="detail-section" id="which-tour">
      <h2 class="detail-section-title">Which ${esc(op.name)} tour should you book?</h2>
      <ul class="operator-chooser">
        ${items.map((c) => {
          const t = bySlug[c.tourSlug];
          return `<li><span class="operator-chooser-if">${esc(c.if)}</span><a href="/tours/${esc(t.slug)}">${esc(t.title)}${t.priceFrom != null ? ` <span class="muted tabular">from $${esc(fmtPrice(t.priceFrom))}</span>` : ""}${arrow}</a></li>`;
        }).join("")}
      </ul>
    </section>`;
}

function reviewsHtml(op) {
  const body = tc.reviewHtml({ review: { methodology: op.review.methodology, praise: op.review.praise, complaints: op.review.complaints } }, { skipRatings: true });
  if (!body) return "";
  return `
    <section class="detail-section" id="reviews">
      <h2 class="detail-section-title">What reviewers say about ${esc(op.name)}</h2>
      ${body}
    </section>`;
}

function policiesHtml(op) {
  const p = op.policies || {};
  const rows = [["Cancellation", p.cancellation], ["Check-in", p.checkIn], ["Ages", p.ages], ["Weather", p.weather]].filter(([, v]) => v && String(v).trim());
  if (!rows.length) return "";
  return `
    <section class="detail-section" id="policies">
      <h2 class="detail-section-title">Policies that apply to every tour</h2>
      ${rows.map(([k, v]) => `<h3 class="detail-sub-title">${esc(k)}</h3>${paragraphs(v)}`).join("")}
    </section>`;
}

function contactHtml(op) {
  const k = op.contact || {};
  const showDirect = (currentSiteInfo().operatorContact || "after-click") === "always";
  const rows = [];
  if (k.website && /^https?:\/\//i.test(k.website)) rows.push(`<li><span>Website:</span> <a href="${esc(k.website)}" target="_blank" rel="noopener nofollow">${esc(k.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))}</a></li>`);
  if (k.address) rows.push(`<li><span>Address:</span> ${esc(k.address)}</li>`);
  if (showDirect && k.phone) rows.push(`<li><span>Phone:</span> ${esc(k.phone)}</li>`);
  if (showDirect && k.email) rows.push(`<li><span>Email:</span> ${esc(k.email)}</li>`);
  if (!rows.length) return "";
  return `
    <section class="detail-section" id="contact">
      <h2 class="detail-section-title">Contact</h2>
      <ul class="contact-extra">${rows.join("")}</ul>
      <p class="contact-note">Tripreviewall is an independent review site. We don't operate these tours; for an existing booking, contact ${esc(op.name)} directly.</p>
    </section>`;
}

function sourcesHtml(op) {
  const list = op.sources.filter((s) => s && /^https?:\/\//.test(s.url || ""));
  return `
    <p class="operator-byline">${op.updatedOn ? `Researched by the Tripreviewall editorial team, last updated ${esc(op.updatedOn)}. ` : ""}We earn a commission if you book through our links, at no extra cost to you; it never changes what we write.</p>
    ${list.length ? `<details class="operator-sources"><summary>Sources (${list.length})</summary><ul>${list.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener nofollow">${esc(s.url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 80))}</a>${s.what ? ` · ${esc(s.what)}` : ""}${s.fetchedOn ? ` · ${esc(s.fetchedOn)}` : ""}</li>`).join("")}</ul></details>` : ""}`;
}

function jsonLd(op, tours) {
  const org = {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${operatorUrl(op)}#org`,
    name: op.name,
    alternateName: op.aliases.length ? op.aliases : undefined,
    url: operatorUrl(op),
    sameAs: op.contact.website && /^https?:\/\//.test(op.contact.website) ? [op.contact.website] : undefined,
    address: op.contact.address ? { "@type": "PostalAddress", streetAddress: op.contact.address, addressRegion: "HI", addressCountry: "US" } : undefined,
    image: op.heroImage ? absUrl(op.heroImage) : undefined,
  };
  const list = tours.length ? {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: `${op.name} tours`,
    itemListElement: tours.map((t, i) => ({ "@type": "ListItem", position: i + 1, url: `${SITE_URL}/tours/${t.slug}`, name: t.title })),
  } : null;
  const crumbs = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
      { "@type": "ListItem", position: 2, name: "Tour companies", item: `${SITE_URL}/operators` },
      { "@type": "ListItem", position: 3, name: op.name },
    ],
  };
  const faq = tc.faqJsonLd({ faq: op.faq });
  return [org, list, crumbs, faq].filter(Boolean).map(jsonLdScript).join("\n");
}

/**
 * Renders the static operator page.
 * `tours` — the operator's published tours (public shape), in display order.
 * `indexable` — from isOperatorIndexable().
 */
function renderOperatorPageHtml(op, tours, { indexable = true } = {}) {
  const canonical = operatorUrl(op);
  const title = pageTitle(op);
  const desc = metaDescription(op, tours);
  const hero = op.heroImage || (tours[0] && tours[0].gallery && tours[0].gallery[0]) || "";
  const first = tours.map((t) => bookingOptions(t)[0] && { t, o: bookingOptions(t)[0] }).find(Boolean);
  const islandSlug = ISLAND_SLUG[op.island];

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canonical}">
${indexable ? "" : '<meta name="robots" content="noindex, follow">\n'}<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title.replace(/ \| Tripreviewall$/, " — Tripreviewall"))}">
<meta property="og:description" content="${esc(desc)}">
${hero ? `<meta property="og:image" content="${esc(absUrl(imgUrl(hero, 1200)))}">` : ""}
<meta property="og:url" content="${canonical}">
<meta property="og:site_name" content="Tripreviewall">
<meta name="twitter:card" content="summary_large_image">
${jsonLd(op, tours)}
${headBoilerplate(["tour-detail", "operator"])}
</head>
<body>

${siteHeader()}

<main id="main">
  <div class="container">
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="/">Home</a><span class="sep" aria-hidden="true">/</span>
      <a href="/operators">Tour companies</a><span class="sep" aria-hidden="true">/</span>
      <span class="current">${esc(op.name)}</span>
    </nav>

    <header class="detail-title-block operator-head">
      <div class="detail-location">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle></svg>
        <span>${esc(op.city ? op.city + ", " : "")}${islandSlug ? `<a href="/destinations/${islandSlug}">${esc(op.island)}</a>` : esc(op.island || "Hawaii")}${op.island ? ", Hawaii" : ""}</span>
      </div>
      <h1 class="detail-h1">${esc(op.name)} reviews</h1>
      ${op.tagline ? `<p class="operator-tagline">${esc(op.tagline)}</p>` : ""}
      ${tours.length ? `<p class="operator-jump"><a href="#compare">Compare ${tours.length > 1 ? `the ${tours.length} tours` : "the tour"}</a>${op.chooser.length ? ` · <a href="#which-tour">Which one to book</a>` : ""}${op.review.praise.length || op.review.complaints.length ? ` · <a href="#reviews">Praise and complaints</a>` : ""}</p>` : ""}
    </header>

    <div class="operator-top">
      <div class="operator-top-main">
        ${hero ? `<div class="operator-hero tour-photo"><img src="${esc(imgUrl(hero, 800))}"${imgSrcset(hero, HERO_WIDTHS) ? ` srcset="${esc(imgSrcset(hero, HERO_WIDTHS))}" sizes="(min-width: 1024px) 760px, 100vw"` : ""} width="1600" height="900" fetchpriority="high" decoding="async" alt="${esc(op.name)}"></div>` : ""}
        ${paragraphs(op.intro)}
      </div>
      <aside class="operator-top-side">
        ${ratingsHtml(op)}
        ${factsHtml(op)}
        ${first ? `<a href="${esc(trackingUrl(first.t.slug, first.o.key, first.o.url, "operator"))}" class="btn btn-primary btn-full" target="_blank" rel="noopener sponsored">Check ${esc(op.name)} availability</a>
        <p class="booking-disclosure">Opens the operator's own booking calendar${first.o.key === "fareharbor" ? " on FareHarbor" : ""}. We may earn a commission, at no extra cost to you.</p>` : ""}
      </aside>
    </div>

    ${compareTableHtml(op, tours)}
    ${chooserHtml(op, tours)}

    ${tours.length ? `
    <section class="detail-section" id="tours">
      <h2 class="detail-section-title">Every ${esc(op.name)} tour we reviewed</h2>
      <div class="similar-tours-scroll operator-tours">
        ${tours.map((t) => tourCardHtml(t, "../", "")).join("")}
      </div>
    </section>` : ""}

    ${reviewsHtml(op)}
    ${policiesHtml(op)}
    ${op.faq.length ? `
    <section class="detail-section" id="faq">
      <h2 class="detail-section-title">Frequently asked questions</h2>
      ${tc.faqHtml({ faq: op.faq })}
    </section>` : ""}
    ${contactHtml(op)}
    ${sourcesHtml(op)}
  </div>
</main>

${siteFooter()}

${scriptTags(["main"])}
</body>
</html>`;
}

/** /operators — every operator that has a page, grouped by island. */
function renderOperatorsHubHtml(entries) {
  const byIsland = {};
  entries.forEach((e) => { (byIsland[e.op.island || "Hawaii"] = byIsland[e.op.island || "Hawaii"] || []).push(e); });
  const islands = Object.keys(byIsland).sort();
  const title = "Hawaii tour companies we review | Tripreviewall";
  const desc = "Every Hawaii tour company we review, with company-wide ratings, their tours side by side and what reviewers praise and complain about.";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${SITE_URL}/operators">
${entries.some((e) => e.indexable) ? "" : '<meta name="robots" content="noindex, follow">\n'}<meta property="og:type" content="website">
<meta property="og:title" content="Hawaii tour companies we review — Tripreviewall">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${SITE_URL}/operators">
<meta property="og:site_name" content="Tripreviewall">
${headBoilerplate(["tour-detail", "operator"])}
</head>
<body>

${siteHeader()}

<main id="main">
  <div class="container">
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="/">Home</a><span class="sep" aria-hidden="true">/</span>
      <span class="current">Tour companies</span>
    </nav>
    <header class="detail-title-block">
      <h1 class="detail-h1">Hawaii tour companies we review</h1>
      <p class="operator-tagline">Pick a company to see its ratings on every platform, all its tours side by side, and the complaints along with the praise.</p>
    </header>
    ${islands.length ? islands.map((isl) => `
    <section class="detail-section">
      <h2 class="detail-section-title">${esc(isl)}</h2>
      <ul class="operator-hub-list">
        ${byIsland[isl].sort((a, b) => a.op.name.localeCompare(b.op.name)).map(({ op, tourCount }) => {
          const r = op.ratings[0];
          return `<li><a href="/operators/${esc(op.slug)}"><strong>${esc(op.name)}</strong></a>
          <span class="muted">${tourCount} tour${tourCount === 1 ? "" : "s"}${r && r.rating != null ? ` · ${Number(r.rating).toFixed(1)} on ${esc(r.platform)}${r.count ? ` (${Number(r.count).toLocaleString("en-US")})` : ""}` : ""}</span>
          ${op.tagline ? `<p>${esc(op.tagline)}</p>` : ""}</li>`;
        }).join("")}
      </ul>
    </section>`).join("") : `<p class="detail-body-text">No company pages yet.</p>`}
  </div>
</main>

${siteFooter()}

${scriptTags(["main"])}
</body>
</html>`;
}

module.exports = { renderOperatorPageHtml, renderOperatorsHubHtml, operatorUrl };
