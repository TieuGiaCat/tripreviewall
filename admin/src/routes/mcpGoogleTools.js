/**
 * Read-only Search Console + GA4 tools for the MCP endpoint (see mcpRoute.js).
 * Until GOOGLE_SA_KEY_FILE / GA4_PROPERTY_ID are set they answer with what is missing.
 */
const google = require("../lib/googleApis");

const clampInt = (v, def, min, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const str = (v) => (v == null ? "" : String(v)).trim();

/** "2026-12-01", "today", "yesterday" or "28daysAgo" → YYYY-MM-DD (UTC). */
function toDate(v, fallback) {
  const s = str(v) || fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date();
  let m;
  if (s === "today") { /* keep */ } else if (s === "yesterday") d.setUTCDate(d.getUTCDate() - 1);
  else if ((m = /^(\d+)daysAgo$/.exec(s))) d.setUTCDate(d.getUTCDate() - Number(m[1]));
  else return null;
  return d.toISOString().slice(0, 10);
}

const GSC_DIMENSIONS = ["query", "page", "country", "device", "date", "searchAppearance"];
const GSC_FILTER_OPS = { contains: "contains", equals: "equals", not_contains: "notContains", not_equals: "notEquals", regex: "includingRegex", not_regex: "excludingRegex" };
const GA4_FILTER_OPS = { equals: "EXACT", contains: "CONTAINS", begins_with: "BEGINS_WITH", ends_with: "ENDS_WITH", regex: "FULL_REGEXP" };

const round = (n, d) => (n == null ? null : Math.round(Number(n) * 10 ** d) / 10 ** d);

module.exports = function googleTools(ToolError) {
  const wrap = (fn) => async (a) => {
    try { return await fn(a || {}); } catch (e) { if (e instanceof google.GoogleError) throw new ToolError(e.message); throw e; }
  };

  return [
    {
      name: "search_console_performance",
      title: "Search Console performance",
      description: "Google Search Console search analytics for tripreviewall.com: clicks, impressions, CTR and average position, grouped by query, page, country, device, date or searchAppearance, with optional filters. Dates are YYYY-MM-DD or today / yesterday / NdaysAgo; data is about 2 days behind. Default: last 28 days by query.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        type: "object",
        properties: {
          start_date: { type: "string", default: "28daysAgo" },
          end_date: { type: "string", default: "today" },
          dimensions: { type: "array", items: { type: "string", enum: GSC_DIMENSIONS }, default: ["query"] },
          filters: {
            type: "array",
            description: "All must match. e.g. [{dimension:'page', operator:'contains', value:'/tours/'}]",
            items: {
              type: "object",
              properties: {
                dimension: { type: "string", enum: ["query", "page", "country", "device", "searchAppearance"] },
                operator: { type: "string", enum: Object.keys(GSC_FILTER_OPS), default: "contains" },
                value: { type: "string", description: "country = 3-letter code (usa), device = DESKTOP / MOBILE / TABLET." },
              },
              required: ["dimension", "value"],
            },
          },
          search_type: { type: "string", enum: ["web", "image", "video", "news", "discover", "googleNews"], default: "web" },
          row_limit: { type: "integer", minimum: 1, maximum: 5000, default: 50 },
          start_row: { type: "integer", minimum: 0, default: 0 },
        },
      },
      run: wrap(async (a) => {
        const startDate = toDate(a.start_date, "28daysAgo"), endDate = toDate(a.end_date, "today");
        if (!startDate || !endDate) throw new ToolError("Dates must be YYYY-MM-DD, today, yesterday or NdaysAgo.");
        const dims = (Array.isArray(a.dimensions) && a.dimensions.length ? a.dimensions : ["query"]).filter((d) => GSC_DIMENSIONS.includes(d));
        const filters = (Array.isArray(a.filters) ? a.filters : []).map((f) => ({
          dimension: f.dimension, operator: GSC_FILTER_OPS[f.operator || "contains"] || "contains", expression: str(f.value),
        }));
        const body = {
          startDate, endDate, dimensions: dims, type: a.search_type || "web", dataState: "all",
          rowLimit: clampInt(a.row_limit, 50, 1, 5000), startRow: clampInt(a.start_row, 0, 0, 1e6),
          ...(filters.length ? { dimensionFilterGroups: [{ groupType: "and", filters }] } : {}),
        };
        const site = google.gscSite();
        const out = await google.googleApi("gsc", `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: "POST", body });
        const rows = (out.rows || []).map((r) => {
          const row = {};
          dims.forEach((d, i) => { row[d] = r.keys[i]; });
          return { ...row, clicks: r.clicks, impressions: r.impressions, ctrPercent: round(r.ctr * 100, 2), position: round(r.position, 1) };
        });
        const totals = rows.reduce((t, r) => ({ clicks: t.clicks + r.clicks, impressions: t.impressions + r.impressions }), { clicks: 0, impressions: 0 });
        return { site, startDate, endDate, dimensions: dims, rowCount: rows.length, totalsOfReturnedRows: totals, rows };
      }),
    },
    {
      name: "search_console_inspect_url",
      title: "Search Console URL inspection",
      description: "Google's index status for one URL of tripreviewall.com: indexed or not and why, last crawl, Google-selected canonical, mobile usability, rich results. Read only (does not request indexing).",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: { type: "object", properties: { url: { type: "string", description: "Full URL, e.g. https://tripreviewall.com/tours/<slug>" } }, required: ["url"] },
      run: wrap(async (a) => {
        const url = str(a.url);
        if (!/^https?:\/\//.test(url)) throw new ToolError("url must be a full https:// address.");
        const out = await google.googleApi("gsc", "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect",
          { method: "POST", body: { inspectionUrl: url, siteUrl: google.gscSite(), languageCode: "en-US" } });
        const r = out.inspectionResult || {};
        return { url, inspectionLink: r.inspectionResultLink, index: r.indexStatusResult || null, mobile: r.mobileUsabilityResult || null, richResults: r.richResultsResult || null };
      }),
    },
    {
      name: "search_console_sitemaps",
      title: "Search Console sitemaps",
      description: "Sitemaps submitted in Search Console for tripreviewall.com, with last download time, errors, warnings and submitted URL counts.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: { type: "object", properties: {} },
      run: wrap(async () => {
        const site = google.gscSite();
        const out = await google.googleApi("gsc", `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/sitemaps`);
        return { site, sitemaps: out.sitemap || [] };
      }),
    },
    {
      name: "analytics_report",
      title: "Google Analytics 4 report",
      description: "Run a GA4 report for tripreviewall.com. Common dimensions: date, pagePath, pageTitle, landingPage, sessionDefaultChannelGroup, sessionSourceMedium, country, city, deviceCategory, eventName, linkUrl. Common metrics: activeUsers, newUsers, sessions, engagedSessions, engagementRate, averageSessionDuration, screenPageViews, eventCount, keyEvents, bounceRate. Dates are YYYY-MM-DD or today / yesterday / NdaysAgo.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        type: "object",
        properties: {
          start_date: { type: "string", default: "28daysAgo" },
          end_date: { type: "string", default: "yesterday" },
          dimensions: { type: "array", items: { type: "string" }, maxItems: 9, default: ["pagePath"] },
          metrics: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10, default: ["screenPageViews", "activeUsers", "sessions"] },
          filters: {
            type: "array", description: "Dimension filters, all must match. e.g. [{dimension:'pagePath', operator:'begins_with', value:'/tours/'}]",
            items: {
              type: "object",
              properties: {
                dimension: { type: "string" },
                operator: { type: "string", enum: Object.keys(GA4_FILTER_OPS), default: "contains" },
                value: { type: "string" },
              },
              required: ["dimension", "value"],
            },
          },
          order_by: { type: "string", description: "A metric or dimension name to sort by (descending for metrics). Default: first metric." },
          limit: { type: "integer", minimum: 1, maximum: 10000, default: 50 },
        },
      },
      run: wrap(async (a) => {
        const startDate = toDate(a.start_date, "28daysAgo"), endDate = toDate(a.end_date, "yesterday");
        if (!startDate || !endDate) throw new ToolError("Dates must be YYYY-MM-DD, today, yesterday or NdaysAgo.");
        const dims = (Array.isArray(a.dimensions) ? a.dimensions : ["pagePath"]).map(str).filter(Boolean);
        const mets = (Array.isArray(a.metrics) && a.metrics.length ? a.metrics : ["screenPageViews", "activeUsers", "sessions"]).map(str).filter(Boolean);
        const filters = (Array.isArray(a.filters) ? a.filters : []).map((f) => ({
          filter: { fieldName: str(f.dimension), stringFilter: { matchType: GA4_FILTER_OPS[f.operator || "contains"] || "CONTAINS", value: str(f.value), caseSensitive: false } },
        }));
        const orderName = str(a.order_by) || mets[0];
        const body = {
          dateRanges: [{ startDate, endDate }],
          dimensions: dims.map((name) => ({ name })), metrics: mets.map((name) => ({ name })),
          limit: clampInt(a.limit, 50, 1, 10000),
          orderBys: [mets.includes(orderName) ? { metric: { metricName: orderName }, desc: true } : { dimension: { dimensionName: orderName } }],
          ...(filters.length ? { dimensionFilter: filters.length === 1 ? filters[0] : { andGroup: { expressions: filters } } } : {}),
        };
        const prop = google.ga4Property();
        const out = await google.googleApi("ga4", `https://analyticsdata.googleapis.com/v1beta/properties/${prop}:runReport`, { method: "POST", body });
        return { property: prop, startDate, endDate, rowCount: out.rowCount || 0, rows: ga4Rows(out) };
      }),
    },
    {
      name: "analytics_realtime",
      title: "Google Analytics 4 realtime",
      description: "Visitors on tripreviewall.com in the last 30 minutes (GA4 realtime). Dimensions such as unifiedScreenName, country, deviceCategory, eventName; metrics activeUsers, screenPageViews, eventCount.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        type: "object",
        properties: {
          dimensions: { type: "array", items: { type: "string" }, default: ["unifiedScreenName"] },
          metrics: { type: "array", items: { type: "string" }, default: ["activeUsers"] },
          limit: { type: "integer", minimum: 1, maximum: 1000, default: 25 },
        },
      },
      run: wrap(async (a) => {
        const dims = (Array.isArray(a.dimensions) ? a.dimensions : ["unifiedScreenName"]).map(str).filter(Boolean);
        const mets = (Array.isArray(a.metrics) && a.metrics.length ? a.metrics : ["activeUsers"]).map(str).filter(Boolean);
        const prop = google.ga4Property();
        const out = await google.googleApi("ga4", `https://analyticsdata.googleapis.com/v1beta/properties/${prop}:runRealtimeReport`, {
          method: "POST",
          body: { dimensions: dims.map((name) => ({ name })), metrics: mets.map((name) => ({ name })), limit: clampInt(a.limit, 25, 1, 1000) },
        });
        return { property: prop, rowCount: out.rowCount || 0, rows: ga4Rows(out) };
      }),
    },
  ];
};

function ga4Rows(out) {
  const dh = (out.dimensionHeaders || []).map((h) => h.name);
  const mh = (out.metricHeaders || []).map((h) => h.name);
  return (out.rows || []).map((r) => {
    const row = {};
    dh.forEach((n, i) => { row[n] = r.dimensionValues[i].value; });
    mh.forEach((n, i) => { const v = Number(r.metricValues[i].value); row[n] = Number.isFinite(v) ? round(v, 4) : r.metricValues[i].value; });
    return row;
  });
}

module.exports.toDate = toDate;
