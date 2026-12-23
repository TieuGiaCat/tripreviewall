const { esc } = require("../utils");
const { headBoilerplate, scriptTags, siteHeader, siteFooter } = require("./layout");
const { fmtPrice, starsRowHtml, tourCardHtml, tourRatingInnerHtml, tourImgAlt, imgUrl, imgSrcset, jsonLdScript, absUrl, brandedTitle } = require("./sharedHtml");

const HERO_SIZES = "(min-width: 1280px) 1200px, 100vw";
const HERO_WIDTHS = [400, 800, 1200, 1600];

const { SITE_URL } = require("../siteConfig");
const { checkLink } = require("../lib/affiliateLinks");
const { currentSiteInfo } = require("../lib/siteInfo");
const tc = require("./tourContent");
const { ratingSources } = require("../lib/tourRating");
const { isTourIndexable } = require("../lib/tourIndexing");
const { trackingUrl, bookingOptions } = require("./tourLinks");
const { isCompanyWideRating } = require("../lib/operators");
const { activePromo } = require("../lib/tourPromo");

/** The tour's reader code, only when it can be used (FareHarbor checkout exists). */
function tourPromo(tour) {
  return tour.fareharborRegularLink ? activePromo(tour.promo) : null;
}

function promoCopyButton(p, extraClass = "") {
  return `<button type="button" class="promo-copy${extraClass ? " " + extraClass : ""}" data-copy-code="${esc(p.code)}" aria-label="Copy code ${esc(p.code)}">Copy code</button>`;
}

/** Banner under the title: the code, what it gives, and where to enter it. */
function promoBannerHtml(tour) {
  const p = tourPromo(tour);
  if (!p) return "";
  const until = p.validUntil ? ` Valid through ${esc(new Date(p.validUntil + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }))}.` : "";
  return `
      <aside class="promo-banner" id="promo" aria-labelledby="promo-title">
        <div class="promo-body">
          <h2 class="promo-title" id="promo-title">${esc(p.offer.charAt(0).toUpperCase() + p.offer.slice(1))} with code <span class="promo-code">${esc(p.code)}</span></h2>
          <p class="promo-how">Exclusive to Tripreviewall readers. Enter the code in the promo code box at FareHarbor checkout.${p.terms ? " " + esc(p.terms) : ""}${until}</p>
        </div>
        ${promoCopyButton(p)}
      </aside>`;
}

/** One line in the booking card, right above the FareHarbor button. */
function promoBookingLineHtml(tour) {
  const p = tourPromo(tour);
  if (!p) return "";
  return `<div class="booking-promo"><p><span class="promo-code">${esc(p.code)}</span> ${esc(p.offer)}</p>${promoCopyButton(p, "promo-copy--small")}</div>`;
}

/**
 * Platform cards for the "Review" tab — Admin tab 2 platforms if any were
 * entered, else the researched public scores (see lib/tourRating.js).
 * No invented numbers: if nothing is collected, the tab says so instead.
 */
function ratingsBySourceForDisplay(tour) { return ratingSources(tour); }

function quickFactsHtml(tour) {
  const items = [
    { label: "From", value: tour.priceFrom != null ? `$${fmtPrice(tour.priceFrom)}` : "On request" },
    { label: "Duration", value: tour.duration || "—" },
    { label: "Tour type", value: tour.tourType || "Tour" },
    { label: "Island", value: tour.island },
  ];
  const icons = {
    0: '<path d="M20.59 13.41 11 3.83A2 2 0 0 0 9.59 3.24L3 3v6.59a2 2 0 0 0 .59 1.41l9.58 9.58a2 2 0 0 0 2.82 0l4.6-4.6a2 2 0 0 0 0-2.82Z"></path><circle cx="7.5" cy="7.5" r="1.5"></circle>',
    1: '<circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline>',
    2: '<polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon><line x1="8" y1="2" x2="8" y2="18"></line><line x1="16" y1="6" x2="16" y2="22"></line>',
    3: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle>',
  };
  return items.map((it, i) => `
    <div class="quickfact">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${icons[i]}</svg>
      <div><div class="quickfact-label">${esc(it.label)}</div><div class="quickfact-value">${esc(it.value)}</div></div>
    </div>`).join("");
}

/** The tour's variants, shown as an informational list (C11). They used to be
 * buttons that looked clickable but changed nothing — price, availability and
 * the exact option are picked on the booking page. */
function variantSelectorHtml(variants) {
  const list = (variants || []).filter(Boolean);
  if (list.length <= 1) return "";
  return `
    <div class="variant-selector" id="variant-block">
      <h3 class="variant-label">Options available</h3>
      <ul class="variant-list">
        ${list.map((v) => `<li class="variant-chip">${esc(v)}</li>`).join("")}
      </ul>
      <p class="variant-note">Choose your option and see its price on the booking page.</p>
    </div>`;
}

/** A package's own booking link — only FareHarbor links that carry our affiliate IDs are shown. */
function packageBookingUrl(p) {
  const url = p && typeof p.bookingUrl === "string" ? p.bookingUrl.trim() : "";
  if (!/^https:\/\//i.test(url)) return "";
  return checkLink("fareharbor", url) === null ? url : "";
}

/** Side-by-side package comparison shown at the top of the Overview tab.
 * Only rendered when the admin ticked "Show packages" and filled at least one. */
function packagesHtml(pk, tourSlug) {
  if (!pk || !pk.show) return "";
  const items = (pk.items || []).filter((p) => p && (p.name || (p.features && p.features.length)));
  if (!items.length) return "";
  const check = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
  return `
          <div class="packages-block">
            <h2 class="detail-section-title">Packages</h2>
            <div class="package-grid">
              ${items.map((p) => `
              <div class="package-card">
                <h3 class="package-name">${esc(p.name || "")}</h3>
                ${p.price != null ? `<div class="package-price"><span class="package-price-amount">$${esc(fmtPrice(p.price))}</span></div>` : ""}
                ${p.features && p.features.length ? `<ul class="package-features">${p.features.map((f) => `<li>${check}<span>${esc(f)}</span></li>`).join("")}</ul>` : ""}
                ${packageBookingUrl(p) ? `<a href="${esc(trackingUrl(tourSlug, "fareharbor", packageBookingUrl(p)))}" class="btn btn-primary btn-full package-cta" target="_blank" rel="noopener sponsored">Check availability</a>` : ""}
              </div>`).join("")}
            </div>
            <p class="package-note">Prices as listed by the operator — check availability for today's rate.</p>
          </div>`;
}

/** True once the October researched content was imported for this tour. */
function hasResearchedContent(tour) {
  const c = tour.content;
  return !!(c && (tc.has(c.verdict && c.verdict.intro) || tc.reviewHtml(c, { skipRatings: true }) || tc.overviewHtml(c, tour)));
}

/** The September verdict (data.verdict): only for tours without researched content. */
function verdictHtml(v) {
  v = v || {};
  return `
    <section class="detail-section">
      <h2 class="visually-hidden">Our verdict</h2>
      <div class="verdict-box">
        <div class="verdict-eyebrow">Tripreviewall's take</div>
        <h3 class="verdict-headline">${esc(v.headline || "")}</h3>
        <div class="verdict-cols">
          <div>
            <div class="verdict-col-title">Good for</div>
            <ul class="verdict-list good">${(v.goodFor || []).map((g) => `<li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>${esc(g)}</li>`).join("")}</ul>
          </div>
          <div>
            <div class="verdict-col-title">Worth knowing</div>
            <ul class="verdict-list knowing">${(v.worthKnowing || []).map((w) => `<li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22c4.97-4.97 8-8.97 8-13a8 8 0 1 0-16 0c0 4.03 3.03 8.03 8 13Z"></path><circle cx="12" cy="9" r="1"></circle></svg>${esc(w)}</li>`).join("")}</ul>
          </div>
        </div>
        <p class="verdict-byline">Assessed by the Tripreviewall editorial team, last reviewed ${esc(v.reviewedByDate || "—")}.</p>
      </div>
    </section>`;
}

function ratingsSectionHtml(tour) {
  const sources = ratingsBySourceForDisplay(tour);
  // The September "Google Maps — summarized" note predates the researched
  // review content and sometimes contradicts it; once a tour has that
  // content (data.content.review) only the newer text is shown.
  const gs = tc.reviewHtml(tour.content, { skipRatings: true }) ? {} : (tour.googleSnapshot || {});
  return `
    <section class="detail-section" id="ratings">
      <h2 class="detail-section-title">Ratings from every source we could find</h2>
      ${sources.length ? `<div class="source-cards">
        ${sources.map((s) => `
          <div class="source-card">
            <div class="source-card-name">${esc(s.name)}</div>
            ${starsRowHtml(s.avg)}
            <div class="source-card-score tabular">${s.avg.toFixed(1)}</div>
            <div class="source-card-count tabular">${s.count ? `${s.count.toLocaleString()} reviews` : "review count not shown"}${s.outOf10 ? ` · ${s.outOf10}/10 on the site` : ""}${s.asOf ? ` · checked ${esc(s.asOf)}` : ""}</div>
          </div>`).join("")}
      </div>` : `<p class="detail-body-text">We haven't collected platform ratings for this tour yet.</p>`}
      ${gs.summaryText ? `
      <div class="google-panel">
        <div class="google-panel-label">Google Maps — Summarized by Our Team</div>
        <div class="google-panel-summary">${esc(gs.summaryText)}</div>
        <div class="google-panel-meta">Last checked ${esc(gs.lastCheckedDate || "—")}</div>
      </div>` : ""}
      <p class="freshness-note">Ratings and review counts are checked periodically and may not reflect same-day changes on each platform.</p>
    </section>`;
}

const CONTACT_ICONS = {
  company: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"></rect></svg>`,
  phone: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>`,
  email: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path><polyline points="22,6 12,13 2,6"></polyline></svg>`,
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>`,
};

/**
 * Contact tab. Admin → Settings → Site Info → "Operator contact on tour pages":
 *   after-click  the phone/email are not written into the page as text; they
 *                travel base64-encoded in data-contact and js/tour-static-hydrate.js
 *                shows them once the visitor has opened a booking link
 *                (remembered per tour in the browser). Until then the tab
 *                offers the booking links.
 *   always       shown right away (old behaviour)
 *   never        tab not rendered
 */
function contactPanelHtml(tour) {
  const mode = currentSiteInfo().operatorContact || "after-click";
  if (mode === "never") return "";
  const k0 = (tour.content && tour.content.contact) || {};
  const hasContact = !!(tour.contactPhone || tour.contactEmail || k0.website || k0.address);
  const note = `<p class="contact-note">This is the tour operator's own contact info, shared for general questions — not for bookings. Book through the booking links for real-time availability and the best price.</p>`;
  const extra = tc.contactExtraHtml(tour.content);
  const contactList = `
          <ul class="highlight-list contact-list">
            ${tour.company ? `<li>${CONTACT_ICONS.company}${esc(tour.company)}</li>` : ""}
            ${tour.contactPhone ? `<li>${CONTACT_ICONS.phone}<a href="tel:${esc(telDigits(tour.contactPhone))}">${esc(tour.contactPhone)}</a></li>` : ""}
            ${tour.contactEmail ? `<li>${CONTACT_ICONS.email}<a href="mailto:${esc(tour.contactEmail)}">${esc(tour.contactEmail)}</a></li>` : ""}
          </ul>${extra}`;
  const none = `<p class="detail-body-text">No direct contact info on file for this operator yet. The fastest way to reach them is by starting a booking — you'll get their confirmation details and support contact right away.</p>`;

  let body;
  if (!hasContact) body = none;
  else if (mode === "always") body = contactList + note;
  else {
    const options = bookingOptions(tour);
    const k = (tour.content && tour.content.contact) || {};
    const payload = Buffer.from(JSON.stringify({ company: tour.company || "", phone: tour.contactPhone || "", email: tour.contactEmail || "", website: k.website || "", address: k.address || "", hours: k.hours || "" }), "utf8").toString("base64");
    body = `
          <div class="contact-gate" data-contact="${esc(payload)}" data-tour="${esc(tour.slug)}">
            <div class="contact-locked">
              <p class="contact-locked-lead">${CONTACT_ICONS.lock}<span>The operator's phone and email appear here after you check availability on one of their booking sites. Live prices and open dates are only shown there.</span></p>
              ${options.length ? `<div class="contact-gate-links">${options.map((o) => `<a href="${esc(trackingUrl(tour.slug, o.key, o.url))}" class="btn ${o.key === "fareharbor" ? "btn-primary" : "btn-secondary"}" target="_blank" rel="noopener sponsored">${o.key === "fareharbor" ? "Check availability on FareHarbor" : "See it on " + esc(o.label)}</a>`).join("")}</div>` : ""}
              <p class="contact-note">Already checked? The details appear automatically when you come back to this tab.</p>
            </div>
            <div class="contact-unlocked" hidden>
              <ul class="highlight-list contact-list" data-contact-list></ul>
              <ul class="contact-extra" data-contact-extra hidden></ul>
              ${note}
              <p class="contact-note">Tripreviewall is an independent review site and does not operate this tour. For changes to an existing booking, contact ${esc(tour.company || "the operator")} directly.</p>
            </div>
          </div>`;
  }
  return `
        <section class="detail-section content-tab-panel" id="tab-contact" role="tabpanel" aria-labelledby="tabbtn-contact" tabindex="0" style="display:none;">
          <h2 class="detail-section-title">Contact</h2>${body}
        </section>`;
}

function telDigits(phone) { return String(phone || "").replace(/[^\d+]/g, ""); }

/** Where the Verdict's text CTA goes: the first booking option (FareHarbor if it exists). */
function verdictCtaHref(tour) {
  const o = bookingOptions(tour)[0];
  return o ? trackingUrl(tour.slug, o.key, o.url) : "";
}

/** Sticky bottom bar on phones/tablets + a bottom sheet listing every booking site. */
function mobileBookingHtml(tour) {
  const options = bookingOptions(tour);
  const primary = options[0];
  const arrow = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>`;
  return `
<div class="mobile-booking-bar" id="mobile-booking-bar">
  <div class="mobile-booking-price"><div style="font-size:11px;color:var(--color-text-muted);">From</div><div class="price tabular">${tour.priceFrom != null ? "$" + esc(fmtPrice(tour.priceFrom)) : "On request"}</div>${tourPromo(tour) ? `<a class="mobile-promo" href="#promo">Code <span class="promo-code">${esc(tourPromo(tour).code)}</span></a>` : ""}</div>
  <div class="mobile-booking-actions">
    ${options.length > 1 ? `<button type="button" class="btn btn-secondary mobile-more-btn" data-booking-sheet="open" aria-haspopup="dialog" aria-controls="booking-sheet" aria-expanded="false">${options.length} options</button>` : ""}
    ${primary ? `<a href="${esc(trackingUrl(tour.slug, primary.key, primary.url))}" class="btn btn-primary" target="_blank" rel="noopener sponsored">${primary.key === "fareharbor" ? "Check availability" : "Book on " + esc(primary.label)}</a>` : ""}
  </div>
</div>
${options.length > 1 ? `
<div class="booking-sheet-backdrop" id="booking-sheet-backdrop" data-booking-sheet="close" hidden></div>
<div class="booking-sheet" id="booking-sheet" role="dialog" aria-modal="true" aria-labelledby="booking-sheet-title" hidden>
  <div class="booking-sheet-head">
    <h3 id="booking-sheet-title">Book this tour on</h3>
    <button type="button" class="booking-sheet-close" data-booking-sheet="close" aria-label="Close">&times;</button>
  </div>
  <div class="booking-sheet-list">
    ${options.map((o) => `<a class="booking-sheet-item${o.key === "fareharbor" ? " is-primary" : ""}" href="${esc(trackingUrl(tour.slug, o.key, o.url))}" target="_blank" rel="noopener sponsored"><span><strong>${esc(o.label)}</strong><small>${esc(o.note)}</small></span>${arrow}</a>`).join("")}
  </div>
  <p class="booking-disclosure">Tripreviewall may earn a commission if you book through these links, at no extra cost to you.</p>
</div>` : ""}`;
}

/**
 * The calendar embed is pasted by editors / imported from CSV. Instead of
 * printing that raw HTML, pull out the script URL and only accept FareHarbor's
 * own calendar embed — anything else (or extra tags) renders nothing.
 */
function fareharborCalendarTag(raw) {
  const m = String(raw || "").match(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i);
  if (!m) return "";
  let u;
  try { u = new URL(m[1].replace(/&amp;/g, "&")); } catch (e) { return ""; }
  if (u.protocol !== "https:" || u.hostname !== "fareharbor.com" || !u.pathname.startsWith("/embeds/script/calendar/")) return "";
  return `<script src="${esc(u.toString())}"></script>`;
}

function bookingSidebarHtml(tour) {
  const bl = tour.bookingLinks || {};
  const showFareharbor = !bl.fareharbor || bl.fareharbor.show !== false;
  const fareharborLink = tour.fareharborRegularLink || null;

  const platforms = [
    { key: "tripadvisor", label: "TripAdvisor" },
    { key: "getyourguide", label: "GetYourGuide" },
    { key: "viator", label: "Viator" },
  ];
  const enabled = platforms.filter((p) => bl[p.key] && bl[p.key].show && bl[p.key].url);

  return `
    <aside class="detail-sidebar-col" id="booking">
      <div class="booking-card">
        <div class="booking-price-label">From</div>
        <div class="booking-price tabular">${tour.priceFrom != null ? "$" + esc(fmtPrice(tour.priceFrom)) : "On request"}</div>
        ${showFareharbor && fareharborLink ? `<div class="booking-trust-line">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
          Real-time availability via FareHarbor
        </div>` : ""}
        ${showFareharbor && fareharborLink ? promoBookingLineHtml(tour) : ""}
        ${showFareharbor && fareharborLink ? `<a href="${esc(trackingUrl(tour.slug, "fareharbor", fareharborLink))}" class="btn btn-primary btn-full" target="_blank" rel="noopener sponsored">Check availability</a>
        <p style="font-size:var(--text-meta);color:var(--color-text-muted);margin:10px 0 0;">This is the tour operator's own booking system — no third-party markup.</p>` : ""}
        ${showFareharbor && fareharborCalendarTag(tour.fareharborCalendarScript) ? `<div class="booking-widget-frame">
          <h4>Select a date</h4>
          ${fareharborCalendarTag(tour.fareharborCalendarScript)}
        </div>` : ""}
        ${enabled.length > 0 ? `
        <div class="booking-secondary-label">Also available on</div>
        <div class="booking-secondary-list">
          ${enabled.map((p) => `<a href="${esc(trackingUrl(tour.slug, p.key, bl[p.key].url))}" class="btn btn-secondary btn-full" target="_blank" rel="noopener sponsored">${p.label}</a>`).join("")}
        </div>` : ""}
        <p class="booking-disclosure">Tripreviewall may earn a commission if you book through the links above, at no extra cost to you.</p>
      </div>
    </aside>`;
}

/**
 * The operator a tour belongs to, as the generator passes it:
 *   { op: normalized operator (published), hasPage: bool, siblings: [other published tours of the operator] }
 * or null when the tour's company has no published operator record.
 */
function operatorStripHtml(tour, ctx) {
  if (!ctx || !ctx.op) return "";
  const op = ctx.op;
  const name = ctx.hasPage ? `<a href="/operators/${esc(op.slug)}">${esc(op.name)}</a>` : esc(op.name);
  const r = op.ratings[0];
  const bits = [];
  if (r && r.rating != null) bits.push(`${Number(r.rating).toFixed(1)} on ${esc(r.platform)}${r.count ? ` from ${Number(r.count).toLocaleString("en-US")} reviews` : ""} across the company`);
  const total = (ctx.siblings || []).length + 1;
  if (ctx.hasPage && total > 1) bits.push(`<a href="/operators/${esc(op.slug)}#compare">compare its ${total} tours</a>`);
  return `<p class="operator-strip">By ${name}${bits.length ? ` · ${bits.join(" · ")}` : ""}</p>`;
}

/**
 * "The short version" — sits above the tabs so the honest part of the page
 * (who should book, who should skip, the top praise and the top complaint)
 * is visible without opening a tab. Built only from the tour's own
 * content.verdict / content.review, with the older verdict fields as a
 * fallback; renders nothing when there is nothing to summarise.
 */
function glanceHtml(tour) {
  const c = tour.content || {};
  const v = c.verdict || {};
  const r = c.review || {};
  const old = tour.verdict || {};
  const clean = (a) => (Array.isArray(a) ? a.filter((x) => x && String(x).trim()) : []);
  const bookIf = (clean(v.bookIf).length ? clean(v.bookIf) : clean(old.goodFor)).slice(0, 3);
  const skipIf = (clean(v.skipIf).length ? clean(v.skipIf) : clean(old.worthKnowing)).slice(0, 3);
  const praise = clean(r.praise).find((t) => t && t.title);
  const complaint = clean(r.complaints).find((t) => t && t.title);
  if (!bookIf.length && !skipIf.length && !praise && !complaint) return "";
  const headline = old.headline ? String(old.headline).trim() : "";
  const li = (items) => items.map((i) => `<li>${tc.inline(i)}</li>`).join("");
  const theme = (label, t, cls) => t ? `<div class="glance-theme ${cls}"><dt>${label}</dt><dd><span class="glance-theme-title">${esc(t.title)}</span>${t.count ? `<span class="glance-theme-count">${esc(t.count)}</span>` : ""}</dd></div>` : "";
  const hasReviewTab = !!(praise || complaint || (c.review && c.review.methodology));
  return `
    <section class="glance" aria-labelledby="glance-title">
      <div class="glance-head">
        <h2 class="glance-title" id="glance-title">The short version</h2>
        ${headline ? `<p class="glance-headline">${esc(headline)}</p>` : ""}
      </div>
      ${bookIf.length || skipIf.length ? `<div class="glance-cols">
        ${bookIf.length ? `<div class="glance-col glance-col--book"><h3 class="glance-col-title">Book it if</h3><ul class="glance-list">${li(bookIf)}</ul></div>` : ""}
        ${skipIf.length ? `<div class="glance-col glance-col--skip"><h3 class="glance-col-title">Skip it if</h3><ul class="glance-list">${li(skipIf)}</ul></div>` : ""}
      </div>` : ""}
      ${praise || complaint ? `<dl class="glance-themes">${theme("Most praised", praise, "glance-theme--pos")}${theme("Most common complaint", complaint, "glance-theme--neg")}</dl>` : ""}
      <p class="glance-links">
        ${hasReviewTab ? `<a href="#tab-review" data-tab-link="tab-review">Read what reviewers say</a>` : ""}
        <a href="#tab-verdict" data-tab-link="tab-verdict">Full verdict and tips</a>
      </p>
    </section>`;
}

function jsonLd(tour, ctx) {
  // TouristTrip (not Product): this site reviews tours, it doesn't sell them,
  // so Product/Offer triggers Google's Merchant listing requirements (return
  // policy, shipping, availability) that can never apply here.
  // No aggregateRating: Google's review-snippet rules forbid marking up
  // ratings aggregated from other websites (TripAdvisor, GetYourGuide...),
  // and TouristTrip isn't an eligible parent type for it anyway — that was
  // the "Invalid object type for field <parent_node>" error.
  const data = {
    "@context": "https://schema.org",
    "@type": "TouristTrip",
    name: tour.title,
    url: `${SITE_URL}/tours/${tour.slug}`,
    description: ((tour.content && tour.content.overview && tour.content.overview.verdictSnippet) || tour.fullDescription || "").slice(0, 300).replace(/\s+\S*$/, ""),
    image: tour.gallery && tour.gallery[0] ? absUrl(tour.gallery[0]) : undefined,
    touristType: tour.tourType || undefined,
    provider: ctx && ctx.op
      ? { "@type": "Organization", name: ctx.op.name, ...(ctx.hasPage ? { "@id": `${SITE_URL}/operators/${ctx.op.slug}#org`, url: `${SITE_URL}/operators/${ctx.op.slug}` } : {}) }
      : (tour.company ? { "@type": "Organization", name: tour.company } : undefined),
    offers: tour.priceFrom ? { "@type": "Offer", price: String(tour.priceFrom), priceCurrency: "USD" } : undefined,
  };
  const breadcrumb = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
      ...(ctx && ctx.op && ctx.hasPage
        ? [{ "@type": "ListItem", position: 2, name: ctx.op.name, item: `${SITE_URL}/operators/${ctx.op.slug}` }]
        : [{ "@type": "ListItem", position: 2, name: "Hawaii Tours", item: `${SITE_URL}/tours` }]),
      { "@type": "ListItem", position: 3, name: tour.title },
    ],
  };
  const faq = tc.faqJsonLd(tour.content);
  return `${jsonLdScript(data)}\n${jsonLdScript(breadcrumb)}${faq ? "\n" + jsonLdScript(faq) : ""}`;
}

/**
 * Renders the full static Tour Detail page HTML.
 * `similarTours` — an array of up to 6 tour objects (same shape), already
 * fetched by the caller (see ssr/generator.js) from the same island.
 * `guides` — articles to link to (lib/islandGuides.js).
 */
function renderTourPageHtml(tour, similarTours, operatorCtx, guides = []) {
  const opCtx = operatorCtx && operatorCtx.op ? operatorCtx : null;
  const siblings = (opCtx && opCtx.siblings) || [];
  const siblingSlugs = new Set(siblings.map((t) => t.slug));
  similarTours = (similarTours || []).filter((t) => !siblingSlugs.has(t.slug));
  const canonical = `${SITE_URL}/tours/${tour.slug}`;
  const pageTitle = tour.metaTitle || `${tour.title} — ${tour.company}`;
  // A meta title that already ends with the brand ("… | TripReviewAll") is used as-is.
  const hasBrand = /tripreviewall\s*$/i.test(pageTitle);
  const fullTitle = brandedTitle(pageTitle);
  const socialTitle = hasBrand ? pageTitle : `${pageTitle} — Tripreviewall`;
  const metaDesc = (tour.metaDescription || tour.fullDescription || `Honest review of ${tour.title}.`).slice(0, 155);
  const heroImg = tour.gallery && tour.gallery[0];

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(metaDesc)}">
<link rel="canonical" href="${canonical}">
${isTourIndexable(tour) ? "" : '<meta name="robots" content="noindex, follow">\n'}<meta property="og:type" content="website">
<meta property="og:title" content="${esc(socialTitle)}">
<meta property="og:description" content="${esc(metaDesc)}">
${heroImg ? `<meta property="og:image" content="${esc(absUrl(imgUrl(heroImg, 1200)))}">` : ""}
<meta property="og:url" content="${canonical}">
<meta property="og:site_name" content="Tripreviewall">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(socialTitle)}">
<meta name="twitter:description" content="${esc(metaDesc)}">
${heroImg ? `<meta name="twitter:image" content="${esc(absUrl(imgUrl(heroImg, 1200)))}">` : ""}
${jsonLd(tour, opCtx)}
${heroImg ? `<link rel="preload" as="image" href="${esc(imgUrl(heroImg, 800))}"${imgSrcset(heroImg, HERO_WIDTHS) ? ` imagesrcset="${esc(imgSrcset(heroImg, HERO_WIDTHS))}" imagesizes="${HERO_SIZES}"` : ""} fetchpriority="high">` : ""}
${headBoilerplate(["tour-detail"])}
</head>
<body>

${siteHeader()}

<main id="main">
  <div class="container">
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="/">Home</a><span class="sep" aria-hidden="true">/</span>
      ${opCtx && opCtx.hasPage ? `<a href="/operators/${esc(opCtx.op.slug)}">${esc(opCtx.op.name)}</a>` : `<a href="/tours">Hawaii Tours</a>`}<span class="sep" aria-hidden="true">/</span>
      <span class="current">${esc(tour.title)}</span>
    </nav>

    <div class="detail-title-block">
      <div class="detail-location">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle></svg>
        <span>${esc(tour.city ? tour.city + ", " : "")}${esc(tour.island)}, Hawaii</span>
      </div>
      <h1 class="detail-h1">${esc(tour.title)}</h1>
      <div class="detail-rating-row">
        <a href="#tab-review" class="detail-rating-link" data-tab-link="tab-review">
          ${tourRatingInnerHtml(tour)}${ratingsBySourceForDisplay(tour).length > 1 ? `
          <span class="count rating-sources-link">See all ${ratingsBySourceForDisplay(tour).length} sources</span>` : ""}${isCompanyWideRating(tour, opCtx && opCtx.op) ? `
          <span class="count">· company-wide score, all ${esc(opCtx.op.name)} tours</span>` : ""}
        </a>
      </div>
      ${operatorStripHtml(tour, opCtx)}
      ${promoBannerHtml(tour)}
    </div>

    <div class="gallery">
      <div class="gallery-main tour-photo" id="gallery-main">
        ${heroImg ? `<img id="gallery-main-img" src="${esc(imgUrl(heroImg, 800))}"${imgSrcset(heroImg, HERO_WIDTHS) ? ` srcset="${esc(imgSrcset(heroImg, HERO_WIDTHS))}" sizes="${HERO_SIZES}"` : ""} width="1600" height="900" fetchpriority="high" decoding="async" alt="${esc(tourImgAlt(tour))}">` : ""}
      </div>
    </div>
    ${(tour.gallery || []).length > 1 ? `
    <div class="gallery-thumbs" id="gallery-thumbs">
      ${tour.gallery.map((url, i) => `<button type="button" class="gallery-thumb tour-photo${i === 0 ? " active" : ""}" data-src="${esc(imgUrl(url, 800))}" data-srcset="${esc(imgSrcset(url, HERO_WIDTHS))}" aria-label="Show photo ${i + 1} of ${tour.gallery.length}"><img src="${esc(imgUrl(url, 160))}" width="160" height="120" loading="lazy" decoding="async" alt=""></button>`).join("")}
    </div>` : ""}
    <p class="gallery-caption">Photo: Operator</p>

    <div class="quickfacts">${quickFactsHtml(tour)}</div>

    <div class="detail-layout">
      <div class="detail-main">
        ${glanceHtml(tour)}

        <div class="content-tabs" role="tablist" aria-label="Tour details">
          <button type="button" class="content-tab active" role="tab" id="tabbtn-overview" aria-controls="tab-overview" aria-selected="true" data-target="tab-overview">Overview</button>
          <button type="button" class="content-tab" role="tab" id="tabbtn-location" aria-controls="tab-location" aria-selected="false" tabindex="-1" data-target="tab-location">Location</button>
          <button type="button" class="content-tab" role="tab" id="tabbtn-review" aria-controls="tab-review" aria-selected="false" tabindex="-1" data-target="tab-review">Review</button>
          <button type="button" class="content-tab" role="tab" id="tabbtn-verdict" aria-controls="tab-verdict" aria-selected="false" tabindex="-1" data-target="tab-verdict">Our verdict</button>
          ${tc.faqHtml(tour.content) ? `<button type="button" class="content-tab" role="tab" id="tabbtn-faq" aria-controls="tab-faq" aria-selected="false" tabindex="-1" data-target="tab-faq">FAQ</button>` : ""}
          ${(currentSiteInfo().operatorContact || "after-click") === "never" ? "" : `<button type="button" class="content-tab" role="tab" id="tabbtn-contact" aria-controls="tab-contact" aria-selected="false" tabindex="-1" data-target="tab-contact">Contact</button>`}
        </div>

        <section class="detail-section content-tab-panel" id="tab-overview" role="tabpanel" aria-labelledby="tabbtn-overview" tabindex="0">
          ${packagesHtml(tour.packages, tour.slug)}
          <h2 class="detail-section-title">Overview</h2>
          ${tc.overviewHtml(tour.content, tour) || `
          <ul class="highlight-list">${(tour.highlights || []).map((h) => `<li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>${esc(h)}</li>`).join("")}</ul>
          <p class="detail-body-text">${esc(tour.fullDescription || "")}</p>`}
          ${variantSelectorHtml(tour.variants)}
        </section>

        <section class="detail-section content-tab-panel" id="tab-location" role="tabpanel" aria-labelledby="tabbtn-location" tabindex="0" style="display:none;">
          <h2 class="detail-section-title">Location</h2>
          ${tour.location && tour.location.lat != null && tour.location.lng != null
            ? `<iframe src="https://maps.google.com/maps?q=${tour.location.lat},${tour.location.lng}&z=14&output=embed" class="map-embed" style="width:100%;height:320px;border:0;" loading="lazy" title="Map showing the approximate location of ${esc(tour.title)}"></iframe>
               <p style="margin-top:10px;"><a href="https://www.google.com/maps?q=${tour.location.lat},${tour.location.lng}" target="_blank" rel="noopener">Open in Google Maps →</a></p>`
            : ""}
          <p class="detail-body-text">${esc(tour.city ? tour.city + ", " : "")}${esc(tour.island)}, Hawaii</p>
          ${tc.locationHtml(tour.content) || `<p style="font-size:var(--text-meta); color:var(--color-text-muted);">Exact meeting point and pickup details are confirmed at booking via FareHarbor.</p>`}
        </section>

        <div class="content-tab-panel" id="tab-review" role="tabpanel" aria-labelledby="tabbtn-review" tabindex="0" style="display:none;">
          ${ratingsSectionHtml(tour)}
          ${tc.reviewHtml(tour.content, { skipRatings: true }) ? `<section class="detail-section"><h2 class="detail-section-title">What the reviews say</h2>${tc.reviewHtml(tour.content, { skipRatings: true })}</section>` : ""}
        </div>

        <div class="content-tab-panel" id="tab-verdict" role="tabpanel" aria-labelledby="tabbtn-verdict" tabindex="0" style="display:none;">
          ${tc.verdictHtml(tour.content, verdictCtaHref(tour)) ? `<section class="detail-section"><h2 class="visually-hidden">Our verdict</h2>${tc.verdictHtml(tour.content, verdictCtaHref(tour))}</section>` : (hasResearchedContent(tour) ? "" : verdictHtml(tour.verdict))}
        </div>

        ${tc.faqHtml(tour.content) ? `<section class="detail-section content-tab-panel" id="tab-faq" role="tabpanel" aria-labelledby="tabbtn-faq" tabindex="0" style="display:none;">
          <h2 class="detail-section-title">Frequently asked questions</h2>
          ${tc.faqHtml(tour.content)}
        </section>` : ""}

        ${contactPanelHtml(tour)}
      </div>

      ${bookingSidebarHtml(tour)}
    </div>

    ${siblings.length ? `
    <section class="section" style="padding-top:0;">
      <h2 class="detail-section-title">More from ${esc(opCtx.op.name)}</h2>
      <div class="similar-tours-scroll">
        ${siblings.map((t) => tourCardHtml(t, "../", "")).join("")}
      </div>
      ${opCtx.hasPage ? `<p style="margin-top:16px;"><a href="/operators/${esc(opCtx.op.slug)}#compare">Compare every ${esc(opCtx.op.name)} tour side by side →</a></p>` : ""}
    </section>` : ""}

    <section class="section" style="padding-top:0;">
      <h2 class="detail-section-title">Similar tours on ${esc(tour.island)}</h2>
      <div class="similar-tours-scroll">
        ${similarTours.length > 0 ? similarTours.map((t) => tourCardHtml(t, "../", "")).join("") : `<p style="color:var(--color-text-muted);">No similar tours found on this island yet.</p>`}
      </div>
    </section>
    ${guides.length ? `
    <section class="section" style="padding-top:0;">
      <h2 class="detail-section-title">Guides for planning your trip</h2>
      <ul class="tour-guide-links">${guides.map((p) => `<li><a href="/blog/${esc(p.slug)}">${esc(p.title)}</a></li>`).join("")}</ul>
    </section>` : ""}
  </div>
</main>

${mobileBookingHtml(tour)}

${siteFooter()}

${scriptTags(["main", "tour-static-hydrate"])}
</body>
</html>`;
}

module.exports = { renderTourPageHtml };
