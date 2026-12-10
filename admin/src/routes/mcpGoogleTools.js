/**
 * Read-only Search Console + GA4 + Google Ads tools for the MCP endpoint (see mcpRoute.js).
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
    {
      name: "google_ads_list_accounts",
      title: "Google Ads accounts",
      description: "List the Google Ads accounts the server can read (id, name, currency, time zone, manager or not), including the client accounts under each manager (MCC). Pass customerId as customer_id and loginCustomerId as login_customer_id in the other google_ads_* tools.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: { type: "object", properties: {} },
      run: wrap(async () => {
        const out = await google.googleApi("ads", `${adsBase()}/customers:listAccessibleCustomers`, { headers: adsHeaders() });
        const ids = (out.resourceNames || []).map((r) => r.split("/")[1]);
        const accounts = [];
        const seen = new Set();
        const add = (a) => { if (!seen.has(a.customerId)) { seen.add(a.customerId); accounts.push(a); } };
        const lists = await Promise.all(ids.map(async (id) => {
          // Reach each account as itself: a manager account the service account was added to
          // directly answers 403 unless login-customer-id names it.
          try {
            const r = await adsSearch(id, "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.status FROM customer", id);
            const c = (r[0] && r[0].customer) || {};
            const list = [{ customerId: id, loginCustomerId: id, name: c.descriptiveName || "", currency: c.currencyCode, timeZone: c.timeZone, manager: !!c.manager, status: c.status }];
            if (c.manager) {
              try {
                const kids = await adsSearch(id, "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.manager, customer_client.status, customer_client.level FROM customer_client WHERE customer_client.level > 0", id);
                for (const k of kids) {
                  const cc = k.customerClient || {};
                  list.push({ customerId: String(cc.id), loginCustomerId: id, name: cc.descriptiveName || "", currency: cc.currencyCode, timeZone: cc.timeZone, manager: !!cc.manager, status: cc.status });
                }
              } catch (e) { list[0].clientsError = e.message.split("\n")[0]; }
            }
            return list;
          } catch (e) { return [{ customerId: id, error: e.message.split("\n")[0] }]; }
        }));
        lists.flat().forEach(add);
        return { accounts };
      }),
    },
    {
      name: "google_ads_performance",
      title: "Google Ads performance",
      description: "Google Ads results for one account over a date range: impressions, clicks, cost, CTR, average CPC, conversions, conversion value and cost per conversion, by campaign, ad group, keyword, search term, ad or day. Cost is in the account currency. Dates are YYYY-MM-DD or today / yesterday / NdaysAgo.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        type: "object",
        properties: {
          customer_id: { type: "string", description: "Account id from google_ads_list_accounts (dashes allowed)." },
          level: { type: "string", enum: Object.keys(ADS_LEVELS), default: "campaign" },
          start_date: { type: "string", default: "30daysAgo" },
          end_date: { type: "string", default: "yesterday" },
          campaign_name_contains: { type: "string" },
          only_enabled: { type: "boolean", default: false, description: "Only enabled campaigns (and ad groups/keywords)." },
          limit: { type: "integer", minimum: 1, maximum: 1000, default: 50 },
          login_customer_id: { type: "string", description: "Manager (MCC) account id, only when the account is reached through a manager." },
        },
        required: ["customer_id"],
      },
      run: wrap(async (a) => {
        const cid = customerId(a.customer_id);
        const lvl = ADS_LEVELS[a.level] || ADS_LEVELS.campaign;
        const startDate = toDate(a.start_date, "30daysAgo"), endDate = toDate(a.end_date, "yesterday");
        if (!startDate || !endDate) throw new ToolError("Dates must be YYYY-MM-DD, today, yesterday or NdaysAgo.");
        const where = [`segments.date BETWEEN '${startDate}' AND '${endDate}'`];
        if (str(a.campaign_name_contains)) where.push(`campaign.name LIKE '%${gaqlLike(a.campaign_name_contains)}%'`);
        if (a.only_enabled) where.push(...lvl.enabled);
        const metrics = ["metrics.impressions", "metrics.clicks", "metrics.cost_micros", "metrics.conversions", "metrics.conversions_value"];
        const q = `SELECT ${[...lvl.fields, ...metrics].join(", ")} FROM ${lvl.from} WHERE ${where.join(" AND ")} ORDER BY ${lvl.order || "metrics.cost_micros DESC"} LIMIT ${clampInt(a.limit, 50, 1, 1000)}`;
        const rows = (await adsSearch(cid, q, a.login_customer_id)).map((r) => {
          const row = {};
          for (const [label, get] of Object.entries(lvl.labels)) row[label] = get(r);
          const m = r.metrics || {};
          const impressions = Number(m.impressions || 0), clicks = Number(m.clicks || 0), cost = Number(m.costMicros || 0) / 1e6, conv = Number(m.conversions || 0);
          return {
            ...row, impressions, clicks, cost: round(cost, 2), ctrPercent: impressions ? round((clicks / impressions) * 100, 2) : 0,
            avgCpc: clicks ? round(cost / clicks, 2) : null, conversions: round(conv, 2), conversionValue: round(Number(m.conversionsValue || 0), 2),
            costPerConversion: conv ? round(cost / conv, 2) : null,
          };
        });
        const totals = rows.reduce((t, r) => ({ impressions: t.impressions + r.impressions, clicks: t.clicks + r.clicks, cost: round(t.cost + r.cost, 2), conversions: round(t.conversions + r.conversions, 2) }), { impressions: 0, clicks: 0, cost: 0, conversions: 0 });
        return { customerId: cid, level: a.level || "campaign", startDate, endDate, rowCount: rows.length, totalsOfReturnedRows: totals, rows };
      }),
    },
    {
      name: "google_ads_query",
      title: "Google Ads query (GAQL)",
      description: "Run any read-only Google Ads Query Language SELECT on one account, for data google_ads_performance does not cover (e.g. ad copy, assets, budgets, bidding strategy, geo or device segments). Money fields are in micros (divide by 1,000,000). Always add a LIMIT.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        type: "object",
        properties: {
          customer_id: { type: "string" },
          query: { type: "string", description: "e.g. SELECT campaign.name, campaign_budget.amount_micros FROM campaign LIMIT 50" },
          login_customer_id: { type: "string" },
        },
        required: ["customer_id", "query"],
      },
      run: wrap(async (a) => {
        const q = str(a.query);
        if (!/^select\s/i.test(q)) throw new ToolError("Only SELECT queries are allowed.");
        const rows = await adsSearch(customerId(a.customer_id), /\blimit\s+\d+\s*$/i.test(q) ? q : `${q} LIMIT 200`, a.login_customer_id);
        return { rowCount: rows.length, rows };
      }),
    },
  ];
};

/* ---------- Google Ads helpers ---------- */
const adsBase = () => `https://googleads.googleapis.com/${(process.env.GOOGLE_ADS_API_VERSION || "v26").trim()}`;
const digits = (v) => str(v).replace(/[^0-9]/g, "");
function adsHeaders(loginCustomerId) {
  const h = {};
  const dev = str(process.env.GOOGLE_ADS_DEVELOPER_TOKEN);
  if (dev) h["developer-token"] = dev; // optional since Sept 2026
  const login = digits(loginCustomerId || process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID);
  if (login) h["login-customer-id"] = login;
  return h;
}
function customerId(v) {
  const id = digits(v);
  if (id.length < 6) throw new google.GoogleError("customer_id must be the Google Ads account id (e.g. 123-456-7890). Use google_ads_list_accounts.");
  return id;
}
// GAQL LIKE: drop quotes/backslashes, bracket-escape wildcards ([%] [_] [[])
const gaqlLike = (v) => str(v).replace(/['"\\]/g, "").replace(/[%_[]/g, (c) => `[${c}]`);

async function adsSearch(cid, query, loginCustomerId) {
  const rows = []; let pageToken;
  for (let page = 0; page < 20; page++) {
    const out = await google.googleApi("ads", `${adsBase()}/customers/${cid}/googleAds:search`, {
      method: "POST", headers: adsHeaders(loginCustomerId), body: { query, ...(pageToken ? { pageToken } : {}) },
    });
    rows.push(...(out.results || []));
    pageToken = out.nextPageToken;
    if (!pageToken) break;
  }
  return rows;
}

const ADS_LEVELS = {
  campaign: {
    from: "campaign", fields: ["campaign.id", "campaign.name", "campaign.status", "campaign.advertising_channel_type"],
    enabled: ["campaign.status = 'ENABLED'"],
    labels: { campaignId: (r) => r.campaign.id, campaign: (r) => r.campaign.name, status: (r) => r.campaign.status, channel: (r) => r.campaign.advertisingChannelType },
  },
  ad_group: {
    from: "ad_group", fields: ["campaign.name", "ad_group.id", "ad_group.name", "ad_group.status"],
    enabled: ["campaign.status = 'ENABLED'", "ad_group.status = 'ENABLED'"],
    labels: { campaign: (r) => r.campaign.name, adGroupId: (r) => r.adGroup.id, adGroup: (r) => r.adGroup.name, status: (r) => r.adGroup.status },
  },
  keyword: {
    from: "keyword_view", fields: ["campaign.name", "ad_group.name", "ad_group_criterion.keyword.text", "ad_group_criterion.keyword.match_type", "ad_group_criterion.status", "ad_group_criterion.quality_info.quality_score"],
    enabled: ["campaign.status = 'ENABLED'", "ad_group.status = 'ENABLED'", "ad_group_criterion.status = 'ENABLED'"],
    labels: {
      campaign: (r) => r.campaign.name, adGroup: (r) => r.adGroup.name, keyword: (r) => r.adGroupCriterion.keyword.text,
      matchType: (r) => r.adGroupCriterion.keyword.matchType, status: (r) => r.adGroupCriterion.status,
      qualityScore: (r) => (r.adGroupCriterion.qualityInfo ? r.adGroupCriterion.qualityInfo.qualityScore : null),
    },
  },
  search_term: {
    from: "search_term_view", fields: ["campaign.name", "ad_group.name", "search_term_view.search_term", "search_term_view.status"],
    enabled: ["campaign.status = 'ENABLED'"],
    labels: { campaign: (r) => r.campaign.name, adGroup: (r) => r.adGroup.name, searchTerm: (r) => r.searchTermView.searchTerm, status: (r) => r.searchTermView.status },
  },
  ad: {
    from: "ad_group_ad", fields: ["campaign.name", "ad_group.name", "ad_group_ad.ad.id", "ad_group_ad.ad.type", "ad_group_ad.status", "ad_group_ad.ad.final_urls"],
    enabled: ["campaign.status = 'ENABLED'", "ad_group_ad.status = 'ENABLED'"],
    labels: {
      campaign: (r) => r.campaign.name, adGroup: (r) => r.adGroup.name, adId: (r) => r.adGroupAd.ad.id, type: (r) => r.adGroupAd.ad.type,
      status: (r) => r.adGroupAd.status, finalUrls: (r) => r.adGroupAd.ad.finalUrls || [],
    },
  },
  day: {
    from: "customer", fields: ["segments.date"], enabled: [], order: "segments.date DESC",
    labels: { date: (r) => r.segments.date },
  },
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
module.exports.gaqlLike = gaqlLike;
module.exports.adsBase = adsBase;
module.exports.adsHeaders = adsHeaders;
module.exports.customerId = customerId;
module.exports.adsSearch = adsSearch;
