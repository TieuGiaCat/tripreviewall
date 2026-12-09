const { esc } = require("../utils");
const { headBoilerplate, scriptTags, siteHeader, siteFooter } = require("./layout");
const { tourCardHtml, imgUrl, coverImg } = require("./sharedHtml");
const { ISLANDS } = require("./islands");
const { ratingSources } = require("../lib/tourRating");

const { SITE_URL, CATEGORY_GRADIENTS, DEFAULT_GRADIENT } = require("../siteConfig");

function blogCardHtml(p) {
  return `
    <a href="/blog/${esc(p.slug)}" class="blog-card">
      <div class="blog-card-image" style="background:${CATEGORY_GRADIENTS[p.category] || DEFAULT_GRADIENT};">${coverImg(p.featuredImage, { sizes: "(min-width: 1024px) 380px, (min-width: 640px) 50vw, 100vw" })}</div>
      <div class="blog-card-body">
        <div class="blog-card-cat">${esc(p.category || "")}</div>
        <h3 class="blog-card-title">${esc(p.title)}</h3>
        <div class="blog-card-meta">${new Date(p.updatedAt).toLocaleDateString("en-US",{year:"numeric",month:"short",day:"numeric",timeZone:"UTC"})}${p.readTime ? " · " + p.readTime + " min read" : ""}</div>
      </div>
    </a>`;
}

/** Review platforms named in the tours' collected ratings, most used first. */
function platformsInUse(tours) {
  const counts = {};
  for (const t of tours) for (const s of ratingSources(t)) {
    if (/website|\./.test(s.name)) continue; // operator sites and small listing sites
    counts[s.name] = (counts[s.name] || 0) + 1;
  }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
}

/** Top Rated: Editor's Picks first, then the review-weighted score (lib/tourRating.js). */
function topRated(a, b) {
  return (b.editorsPick ? 1 : 0) - (a.editorsPick ? 1 : 0) || (b.ratingScore || -1) - (a.ratingScore || -1) || a.title.localeCompare(b.title);
}

function renderHomeHtml(tours, posts, islandCounts, destinationsBySlug = {}) {
  // One tour per operator, so a company-wide review count can't fill the row.
  const seen = new Set();
  const featured = tours.slice().sort(topRated)
    .filter((t) => { const k = (t.company || t.slug).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 8);
  const platforms = platformsInUse(tours);
  const rated = tours.filter((t) => t.aggregatedRating > 0).length;
  const platformList = platforms.length > 4 ? `${platforms.slice(0, 4).join(", ")} and ${platforms.length - 4} more` : platforms.join(", ");
  const latestPosts = [...posts].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)).slice(0, 3);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Tripreviewall — Honest Hawaii Tour Reviews</title>
<meta name="description" content="We read real Hawaii tour reviews on Google, TripAdvisor, Viator and more — then show you the full picture, 5-star and 1-star alike.">
<link rel="canonical" href="${SITE_URL}/">
<link rel="alternate" type="application/rss+xml" title="Tripreviewall Blog RSS Feed" href="${SITE_URL}/rss.xml">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Tripreviewall">
<meta property="og:title" content="Tripreviewall — Honest Hawaii Tour Reviews">
<meta property="og:description" content="We read real Hawaii tour reviews — then show you the full picture, 5-star and 1-star alike.">
<meta property="og:url" content="${SITE_URL}/">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Tripreviewall — Honest Hawaii Tour Reviews">
<meta name="twitter:description" content="We read real Hawaii tour reviews — then show you the full picture, 5-star and 1-star alike.">
${headBoilerplate()}
</head>
<body>

${siteHeader()}

<main id="main">

  <section class="hero">
    <div class="hero-bg" style="background-color:#0B3B4F; background-image:linear-gradient(160deg,#0B3B4F 0%,#134a61 60%,#0B3B4F 100%);"></div>
    <div class="container hero-content">
      <p class="hero-eyebrow">Honest Hawaii Tour Reviews</p>
      <h1 class="hero-headline">Hawaii tours, reviewed honestly — 5-star and 1-star alike.</h1>
      <p class="hero-subhead">We read real reviews on Google, TripAdvisor, Viator and more — then show you the full picture, not just the highlights.</p>

      <form class="search-bar" data-strip-empty role="search" aria-label="Search tours" action="/tours" method="get">
        <label class="search-field">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle></svg>
          <select name="island" aria-label="Island">
            <option value="">All Islands</option><option value="Oahu">Oahu</option><option value="Maui">Maui</option><option value="Kauai">Kauai</option><option value="Big Island">Big Island</option>
          </select>
        </label>
        <label class="search-field">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M16.24 7.76l-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z"></path></svg>
          <select name="type" aria-label="Tour type">
            <option value="">All Types</option><option value="Snorkel">Snorkel</option><option value="Luau">Luau</option><option value="Hiking">Hiking</option><option value="Boat Tour">Boat Tour</option><option value="Helicopter">Helicopter</option><option value="Zipline">Zipline</option><option value="Surf Lessons">Surf Lessons</option>
          </select>
        </label>
        <label class="search-field">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
          <input type="search" name="q" placeholder="Keyword, e.g. sunset" aria-label="Keyword">
        </label>
        <button type="submit" class="btn btn-primary search-submit">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
          Search Tours
        </button>
      </form>
      <p class="hero-quicklinks">Popular: <a href="/tours?type=Snorkel">Snorkel tours</a> · <a href="/tours?island=Maui&amp;type=Luau">Maui luau</a> · <a href="/tours?island=Kauai&amp;type=Helicopter">Kauai helicopter</a></p>
    </div>
  </section>

  <section class="proof-strip">
    <div class="container proof-grid">
      <div class="proof-item">
        <div class="proof-number tabular">${tours.length}</div>
        <div class="proof-desc">Hawaii tours tracked</div>
        <div class="proof-caption">Oahu, Maui, Kauai &amp; Big Island · list updated continuously</div>
      </div>
      <div class="proof-item">
        <div class="proof-number tabular">${platforms.length}</div>
        <div class="proof-desc">review platforms checked</div>
        <div class="proof-caption">${esc(platformList)}${rated < tours.length ? ` · ratings found for ${rated} of ${tours.length} tours` : ""}</div>
      </div>
      <div class="proof-item">
        <div class="proof-desc" style="font-size:var(--text-body-lg);font-weight:600;margin-bottom:0;">We publish every rating we collect — 1★ through 5★, no exceptions.</div>
        <div class="proof-caption" style="margin-top:8px;">This is the whole point of the site.</div>
      </div>
    </div>
  </section>

  <section class="section">
    <div class="container">
      <div class="section-header-row">
        <div>
          <h2 class="section-title">Editor's Picks</h2>
          <p class="section-subtext">Editor's picks first, then the best-rated tours, weighted by how many reviews back each score.</p>
        </div>
      </div>
      <div class="tab-row">
        <button type="button" class="tab-btn active" data-tab="top-rated" aria-pressed="true">Top Rated</button>
        <button type="button" class="tab-btn" data-tab="most-reviewed" aria-pressed="false">Most Reviewed</button>
      </div>
      <div class="tour-grid" id="tour-grid">${featured.map((t) => tourCardHtml(t, "", "")).join("")}</div>
      <div class="view-all-wrap"><a href="/tours" class="btn btn-secondary">View All Tours</a></div>
    </div>
  </section>

  <section class="section" style="background:var(--color-bg-alt); border-top:1px solid var(--color-border); border-bottom:1px solid var(--color-border);">
    <div class="container">
      <div class="section-header" style="text-align:center;"><h2 class="section-title">How We Work</h2></div>
      <div class="how-grid centered">
        <div>
          <div class="how-item-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg></div>
          <h3 class="how-item-title">We check every platform we can find</h3>
          <p class="how-item-desc">${esc(platformList || "Google, TripAdvisor, Viator")} — each score is shown on its own, with its review count and the month we checked it, so you're not stuck opening five tabs.</p>
        </div>
        <div>
          <div class="how-item-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 12l2 2 4-4"></path><path d="M12 3l8 4v5c0 5-3.5 8.5-8 9-4.5-.5-8-4-8-9V7l8-4Z"></path></svg></div>
          <h3 class="how-item-title">We read the reviews, not just the stars</h3>
          <p class="how-item-desc">We count how often each praise and complaint comes up — "5 of 59 reviews mention choppy water" — instead of a vague summary.</p>
        </div>
        <div>
          <div class="how-item-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z"></path><circle cx="12" cy="12" r="3"></circle></svg></div>
          <h3 class="how-item-title">1-star complaints stay next to 5-star praise</h3>
          <p class="how-item-desc">Every tour page lists the most common complaints alongside the praise, and says when a problem was outside the operator's control.</p>
        </div>
      </div>
    </div>
  </section>

  <section class="section">
    <div class="container">
      <div class="section-header"><h2 class="section-title">Explore by Island</h2></div>
      <div class="dest-grid">
        ${ISLANDS.map((isl) => {
          const heroImage = destinationsBySlug[isl.slug] && destinationsBySlug[isl.slug].heroImage;
          return `
        <a class="dest-card" href="/destinations/${isl.slug}" style="background:${isl.gradient};">
          ${coverImg(heroImage, { sizes: "(min-width: 1024px) 300px, 50vw" })}
          <div class="dest-card-content"><h3 class="dest-card-name">${isl.name}</h3>
          <div class="dest-card-count">${islandCounts[isl.name] || 0} tours tracked</div></div>
        </a>`;
        }).join("")}
      </div>
    </div>
  </section>

  <section class="section" style="padding-bottom:96px;">
    <div class="container">
      <div class="section-header-row"><h2 class="section-title" style="margin-bottom:0;">From the Editors</h2></div>
      <div class="blog-grid" id="home-blog-grid">${latestPosts.length ? latestPosts.map(blogCardHtml).join("") : `<p style="color:var(--color-text-muted);">New articles are on their way.</p>`}</div>
      <div class="read-all-wrap"><a href="/blog" class="btn btn-tertiary">Read All Articles →</a></div>
    </div>
  </section>

</main>

${siteFooter()}

${scriptTags(["data-loader", "main"])}
</body>
</html>`;
}

module.exports = { renderHomeHtml };
