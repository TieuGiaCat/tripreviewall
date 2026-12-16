/**
 * MCP endpoint — lets Claude (claude.ai custom connector, Claude Desktop,
 * Claude Code) read the site's data and create DRAFTS through the Model
 * Context Protocol, Streamable HTTP transport, stateless JSON responses.
 *
 *   POST /mcp      JSON-RPC 2.0 (initialize, ping, tools/list, tools/call)
 *   GET  /mcp      405 (no server-initiated stream)
 *
 * Auth: every request must carry  Authorization: Bearer <MCP_TOKEN>  (set in
 * .env). When MCP_TOKEN is not set, the endpoint does not exist (404).
 *
 * Claude can create/update tours and posts and publish or unpublish them, so
 * the owner never has to push content by hand. It can never delete anything
 * or touch users/settings. Every write goes to the Audit Log as "claude-mcp".
 * It can also read Google Search Console, GA4 and Google Ads (mcpGoogleTools.js), and
 * build Google Ads campaigns that are always created PAUSED (mcpGoogleAdsWrite.js).
 */
const crypto = require("crypto");
const db = require("../db"); // db.query (not destructured) so tests can stub it

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 2 * 1024 * 1024;
const MCP_USER = { userId: null, email: "claude-mcp" };

/* ---------- helpers ---------- */
function tokenOk(req) {
  const expected = process.env.MCP_TOKEN || "";
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ""));
  if (!expected || !m) return false;
  const a = crypto.createHash("sha256").update(m[1].trim()).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("Request body too large (max 2 MB).")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, status, obj, extra = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra });
  res.end(obj === undefined ? "" : JSON.stringify(obj));
}

const clampInt = (v, def, min, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const str = (v) => (v == null ? "" : String(v)).trim();
const iso = (d) => (d ? new Date(d).toISOString() : null);
const { ratingSummary } = require("../lib/tourRating");

/** list_tours rating: the same real rating the site shows (no 4.5/250 stand-in). */
function listRating(r) {
  const s = ratingSummary({ aggregatedRating: r.agg, reviewCountTotal: r.cnt, ratingsBySource: r.rbs || {},
    content: { review: { ratings: r.researched || [] }, contact: r.contact || {} } });
  return { rating: s.rating, reviewCount: s.count, ratingSource: s.source || null };
}

/** A tool failure the model should see (isError result, not a protocol error). */
class ToolError extends Error {}

/* ---------- tools ---------- */
const TOOLS = [
  {
    name: "list_tours",
    title: "List tours",
    description: "List tours on tripreviewall.com (drafts and published) with rating, review count, price and last update. Filter by status, island or a text search on name/company/slug.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["draft", "published"], description: "Only tours with this status." },
        island: { type: "string", description: "Island name, e.g. Oahu, Maui, Big Island, Kauai." },
        search: { type: "string", description: "Text found in the tour name, company or slug." },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
    },
    async run(a) {
      const where = []; const params = [];
      if (a.status) { params.push(a.status); where.push(`status = $${params.length}`); }
      if (a.island) { params.push(str(a.island)); where.push(`island ILIKE $${params.length}`); }
      if (a.search) { params.push(`%${str(a.search)}%`); where.push(`(slug ILIKE $${params.length} OR data->>'name' ILIKE $${params.length} OR data->>'company' ILIKE $${params.length})`); }
      const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const limit = clampInt(a.limit, 50, 1, 200), offset = clampInt(a.offset, 0, 0, 1e6);
      const [rows, count] = await Promise.all([
        db.query(`SELECT slug, status, island, price_from, updated_at, published_at, data->>'name' AS name, data->>'company' AS company,
                         data->>'tourType' AS tour_type, data->'aggregatedRating' AS agg, data->'reviewCountTotal' AS cnt,
                         data->'ratingsBySource' AS rbs, data->'content'->'review'->'ratings' AS researched, data->'content'->'contact' AS contact
                  FROM tours ${w} ORDER BY updated_at DESC LIMIT ${limit} OFFSET ${offset}`, params),
        db.query(`SELECT COUNT(*) AS n FROM tours ${w}`, params),
      ]);
      return {
        total: Number(count.rows[0].n), limit, offset,
        tours: rows.rows.map((r) => ({
          slug: r.slug, name: r.name || r.slug, company: r.company || "", status: r.status, island: r.island || "",
          tourType: r.tour_type || "", priceFrom: r.price_from != null ? Number(r.price_from) : null,
          ...listRating(r),
          url: r.status === "published" ? `${siteUrl()}/tours/${r.slug}` : null,
          updatedAt: iso(r.updated_at), publishedAt: iso(r.published_at),
        })),
      };
    },
  },
  {
    name: "get_tour",
    title: "Get one tour",
    description: "Full record of one tour by slug (any status): all page content (overview, reviews, verdict, FAQ), ratings by platform, packages, affiliate booking links, gallery, location, SEO scores. Use updatedAt as expected_updated_at when importing changes.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"] },
    async run(a) {
      const r = await db.query(`SELECT id, slug, status, island, price_from, duration_minutes, updated_at, published_at, created_at, data FROM tours WHERE slug = $1`, [str(a.slug)]);
      if (!r.rows.length) throw new ToolError(`No tour with slug "${str(a.slug)}". Use list_tours to find the slug.`);
      const t = r.rows[0];
      const data = { ...(t.data || {}) };
      delete data.galleryImportSources; // internal bookkeeping only
      return {
        slug: t.slug, status: t.status, island: t.island, priceFrom: t.price_from != null ? Number(t.price_from) : null,
        durationMinutes: t.duration_minutes, url: t.status === "published" ? `${siteUrl()}/tours/${t.slug}` : null,
        adminEditUrl: `${siteUrl()}/admin/tours/${t.id}/edit`,
        updatedAt: iso(t.updated_at), publishedAt: iso(t.published_at), createdAt: iso(t.created_at), data,
      };
    },
  },
  {
    name: "list_posts",
    title: "List blog posts",
    description: "List blog articles (draft, scheduled and published) with category, topic/island, format, focus keyphrase and last update. For a scheduled post, scheduledFor is when it goes live.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["draft", "scheduled", "published"] },
        category: { type: "string" },
        search: { type: "string", description: "Text found in the title or slug." },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
    },
    async run(a) {
      const where = []; const params = [];
      if (a.status) { params.push(a.status); where.push(`status = $${params.length}`); }
      if (a.category) { params.push(str(a.category)); where.push(`category ILIKE $${params.length}`); }
      if (a.search) { params.push(`%${str(a.search)}%`); where.push(`(slug ILIKE $${params.length} OR data->>'title' ILIKE $${params.length})`); }
      const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const limit = clampInt(a.limit, 50, 1, 200), offset = clampInt(a.offset, 0, 0, 1e6);
      const [rows, count] = await Promise.all([
        db.query(`SELECT slug, status, category, island_tag, content_format, updated_at, published_at, data->>'title' AS title,
                         data->>'focusKeyphrase' AS keyphrase FROM posts ${w} ORDER BY updated_at DESC LIMIT ${limit} OFFSET ${offset}`, params),
        db.query(`SELECT COUNT(*) AS n FROM posts ${w}`, params),
      ]);
      return {
        total: Number(count.rows[0].n), limit, offset,
        posts: rows.rows.map((r) => ({
          slug: r.slug, title: r.title || r.slug, status: r.status, category: r.category, topic: r.island_tag,
          contentFormat: r.content_format, focusKeyphrase: r.keyphrase, url: r.status === "published" ? `${siteUrl()}/blog/${r.slug}` : null,
          updatedAt: iso(r.updated_at), publishedAt: r.status === "scheduled" ? null : iso(r.published_at), ...scheduledFields(r),
        })),
      };
    },
  },
  {
    name: "get_post",
    title: "Get one blog post",
    description: "Full blog article by slug (any status), including the HTML body, meta fields and SEO scores.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"] },
    async run(a) {
      const r = await db.query(`SELECT id, slug, status, category, island_tag, content_format, updated_at, published_at, data FROM posts WHERE slug = $1`, [str(a.slug)]);
      if (!r.rows.length) throw new ToolError(`No post with slug "${str(a.slug)}".`);
      const p = r.rows[0];
      return {
        slug: p.slug, status: p.status, category: p.category, topic: p.island_tag, contentFormat: p.content_format,
        url: p.status === "published" ? `${siteUrl()}/blog/${p.slug}` : null, adminEditUrl: `${siteUrl()}/admin/posts/${p.id}/edit`,
        updatedAt: iso(p.updated_at), publishedAt: p.status === "scheduled" ? null : iso(p.published_at), ...scheduledFields(p), data: p.data || {},
      };
    },
  },
  {
    name: "get_publishing_schedule",
    title: "Blog publishing schedule",
    description: "The queue of scheduled blog posts (soonest first, with go-live times in UTC and Hawaii time) and the next free day for a new one. Posts go out at most one a day so the site doesn't publish in bursts.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: {} },
    async run() {
      const schedule = require("../lib/postSchedule");
      const [queue, days] = await Promise.all([schedule.scheduledPosts(), schedule.takenDays()]);
      const next = schedule.nextFreeSlot(days);
      return {
        scheduled: queue.map((r) => ({ slug: r.slug, title: r.title || r.slug, scheduledFor: iso(r.published_at), scheduledForHawaii: schedule.formatHst(r.published_at) })),
        nextFreeSlot: iso(next), nextFreeSlotHawaii: schedule.formatHst(next),
        rule: "One post a day at the daily slot (BLOG_PUBLISH_TIME, Hawaii time). The server publishes scheduled posts within a minute of their time.",
      };
    },
  },
  {
    name: "affiliate_click_stats",
    title: "Affiliate click stats",
    description: "Counts of affiliate booking-link clicks (FareHarbor, Tripadvisor, GetYourGuide, Viator) over the last N days, grouped by tour, article, platform, day, source (tour page / article / ad landing page) or flag. By default only real clicks are counted: clicks flagged as bot, burst (too many from one IP), repeat (same visitor, same button within 30 min) or unknown (page not live) are left out and summarised in filteredOut. Set include_flagged to count them too. uniqueVisitors counts distinct daily visitors (clicks logged since Dec 2026 only).",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "integer", minimum: 1, maximum: 730, default: 30 },
        group_by: { type: "string", enum: ["tour", "post", "platform", "day", "tour_platform", "source", "flag"], default: "tour" },
        tour_slug: { type: "string", description: "Only clicks for this tour (tour page and its landing page)." },
        platform: { type: "string", enum: ["fareharbor", "tripadvisor", "getyourguide", "viator"] },
        source: { type: "string", enum: ["tour", "article", "landing", "operator"], description: "Only clicks from tour pages, articles, ad landing pages or company pages." },
        include_flagged: { type: "boolean", default: false, description: "Also count clicks flagged as bot/burst/repeat/unknown." },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
      },
    },
    async run(a) {
      const days = clampInt(a.days, 30, 1, 730), limit = clampInt(a.limit, 50, 1, 500);
      const params = [days]; const base = ["clicked_at >= now() - ($1 || ' days')::interval"];
      if (a.tour_slug) { params.push(str(a.tour_slug)); base.push(`tour_slug = $${params.length}`); }
      if (a.platform) { params.push(a.platform); base.push(`platform = $${params.length}`); }
      if (a.source) { params.push(a.source); base.push(`source = $${params.length}`); }
      const groups = {
        tour: { cols: "tour_slug", extra: "tour_slug IS NOT NULL" },
        post: { cols: "post_slug", extra: "post_slug IS NOT NULL" },
        platform: { cols: "platform" },
        day: { cols: "to_char(date_trunc('day', clicked_at), 'YYYY-MM-DD') AS day", groupBy: "1", order: "1 DESC" },
        tour_platform: { cols: "tour_slug, platform", extra: "tour_slug IS NOT NULL" },
        source: { cols: "source" },
        flag: { cols: "coalesce(flag, 'counted') AS flag", groupBy: "1" },
      };
      const groupBy = groups[a.group_by] ? a.group_by : "tour";
      const g = groups[groupBy];
      const showAll = a.include_flagged === true || groupBy === "flag";
      const where = [...base, ...(showAll ? [] : ["flag IS NULL"]), ...(g.extra ? [g.extra] : [])];
      const sql = `SELECT ${g.cols}, COUNT(*)::int AS clicks, COUNT(DISTINCT visitor)::int AS unique_visitors FROM click_logs WHERE ${where.join(" AND ")}
                   GROUP BY ${g.groupBy || g.cols} ORDER BY ${g.order || "clicks DESC"} LIMIT ${limit}`;
      const totalWhere = [...base, ...(showAll ? [] : ["flag IS NULL"])].join(" AND ");
      const [rows, total, flagged] = await Promise.all([
        db.query(sql, params),
        db.query(`SELECT COUNT(*)::int AS n, COUNT(DISTINCT visitor)::int AS v FROM click_logs WHERE ${totalWhere}`, params),
        db.query(`SELECT flag, COUNT(*)::int AS n FROM click_logs WHERE ${base.join(" AND ")} AND flag IS NOT NULL GROUP BY flag ORDER BY 2 DESC`, params),
      ]);
      const filteredOut = Object.fromEntries(flagged.rows.map((r) => [r.flag, r.n]));
      return {
        days, groupBy, countsFlagged: showAll, totalClicks: total.rows[0].n, uniqueVisitors: total.rows[0].v,
        filteredOut, rows: rows.rows,
      };
    },
  },
  {
    name: "list_leads",
    title: "List leads",
    description: "Contact and transportation enquiries sent through the site, newest first (name, email, phone, message, service details, status).",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["new", "contacted", "closed"] },
        source: { type: "string", enum: ["contact", "transportation"] },
        days: { type: "integer", minimum: 1, maximum: 730, description: "Only leads from the last N days." },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
    },
    async run(a) {
      const where = []; const params = [];
      if (a.status) { params.push(a.status); where.push(`status = $${params.length}`); }
      if (a.source) { params.push(a.source); where.push(`source = $${params.length}`); }
      if (a.days) { params.push(clampInt(a.days, 30, 1, 730)); where.push(`created_at >= now() - ($${params.length} || ' days')::interval`); }
      const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const r = await db.query(`SELECT id, source, status, created_at, data FROM leads ${w} ORDER BY created_at DESC LIMIT ${clampInt(a.limit, 20, 1, 100)}`, params);
      return {
        leads: r.rows.map((l) => {
          const d = { ...(l.data || {}) };
          delete d.ipAddress; delete d.userAgent; // not needed to follow up
          return { id: l.id, source: l.source, status: l.status, createdAt: iso(l.created_at), ...d };
        }),
      };
    },
  },
  {
    name: "recent_admin_activity",
    title: "Recent admin activity",
    description: "The Audit Log: who created/updated/deleted what in the admin, newest first. Changes made through this connector appear as claude-mcp.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        target_type: { type: "string", description: "e.g. tour, post, user, settings" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 30 },
      },
    },
    async run(a) {
      const params = []; let w = "";
      if (a.target_type) { params.push(str(a.target_type)); w = `WHERE target_type = $1`; }
      const r = await db.query(`SELECT user_email, action, target_type, target_id, summary, created_at FROM audit_log ${w}
                                ORDER BY created_at DESC LIMIT ${clampInt(a.limit, 30, 1, 100)}`, params);
      return { entries: r.rows.map((e) => ({ ...e, created_at: iso(e.created_at) })) };
    },
  },
  {
    name: "list_operators",
    title: "List operators (companies)",
    description: "List tour companies, shows and venues (operators) with page type, status, and how many tours join each. Company and venue operators have a public page at /operators/<slug>.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { status: { type: "string", enum: ["draft", "published"] } } },
    async run(a) {
      const { normalizeOperator, toursForOperator, hasPage } = require("../lib/operators");
      let rows;
      try { rows = (await db.query(`SELECT slug, status, updated_at, data FROM operators ${a.status ? "WHERE status = $1" : ""} ORDER BY slug`, a.status ? [a.status] : [])).rows; }
      catch (e) { if (e.code === "42P01") throw new ToolError("The operators table does not exist yet. Run npm run migrate on the server."); throw e; }
      const tours = (await db.query(`SELECT slug, status, data FROM tours`)).rows.map((r) => ({ slug: r.slug, status: r.status, company: (r.data || {}).company || "", operatorSlug: (r.data || {}).operatorSlug || "", priceFrom: null }));
      const ops = rows.map(normalizeOperator);
      return {
        operators: ops.map((op) => {
          const mine = toursForOperator(op, tours, ops);
          return {
            slug: op.slug, name: op.name, pageType: op.pageType, status: op.status, island: op.island,
            tours: mine.length, publishedTours: mine.filter((t) => t.status === "published").length,
            url: op.status === "published" && hasPage(op) ? `${siteUrl()}/operators/${op.slug}` : null, updatedAt: iso(op.updatedAt),
          };
        }),
      };
    },
  },
  {
    name: "get_operator",
    title: "Get one operator",
    description: "Full operator record by slug (as an importable operator JSON) plus the tours that join it. Use updatedAt as expected_updated_at when importing changes.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"] },
    async run(a) {
      const { normalizeOperator, toursForOperator } = require("../lib/operators");
      let row;
      try { row = (await db.query(`SELECT slug, status, updated_at, published_at, data FROM operators WHERE slug = $1`, [str(a.slug)])).rows[0]; }
      catch (e) { if (e.code === "42P01") throw new ToolError("The operators table does not exist yet. Run npm run migrate on the server."); throw e; }
      if (!row) throw new ToolError(`No operator with slug "${str(a.slug)}". Use list_operators.`);
      const op = normalizeOperator(row);
      const tours = (await db.query(`SELECT slug, status, price_from, data FROM tours`)).rows
        .map((r) => ({ slug: r.slug, status: r.status, name: (r.data || {}).name || r.slug, company: (r.data || {}).company || "", operatorSlug: (r.data || {}).operatorSlug || "", priceFrom: r.price_from != null ? Number(r.price_from) : null }));
      return {
        status: row.status, updatedAt: iso(row.updated_at), publishedAt: iso(row.published_at),
        operatorJson: { schemaVersion: 1, slug: row.slug, data: row.data || {} },
        tours: toursForOperator(op, tours, [op]).map((t) => ({ slug: t.slug, name: t.name, status: t.status, priceFrom: t.priceFrom })),
      };
    },
  },
  {
    name: "check_operator_json",
    title: "Check operator JSON (dry run)",
    description: "Validate a <slug>.operator.json (schemaVersion, slug, data: name, pageType company|venue|show|single, ratings, review, tours, compareColumns, chooser, policies, faq, contact, sources, seo, marketing) and report errors, warnings, changed fields and which tours join it. Writes nothing. Always run before import_operator_json.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { operator_json: { type: "string" } }, required: ["operator_json"] },
    async run(a) {
      const { prepareOperator } = require("../lib/operatorStore");
      const p = await prepareOperator(jsonText(a.operator_json));
      return {
        ok: p.errors.length === 0, errors: p.errors, warnings: p.warnings,
        ...(p.doc ? { slug: p.doc.slug, action: p.existing ? "update" : "create", currentStatus: p.existing ? p.existing.status : null,
          expectedUpdatedAt: p.existing ? iso(p.existing.updated_at) : "", changes: p.changes, matchedTours: p.matchedTours, hasPublicPage: p.hasPublicPage } : {}),
      };
    },
  },
  {
    name: "import_operator_json",
    title: "Import operator JSON",
    description: "Create an operator, or replace the data of the operator with the same slug. A new operator is saved as Draft; with publish: true it goes live (company/venue page at /operators/<slug> and the company strip on its tour pages). Updating a published operator rebuilds its live pages right away, so show the owner the check_operator_json result and get their OK first.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        operator_json: { type: "string" },
        expected_updated_at: { type: "string", description: "expectedUpdatedAt from check_operator_json (empty string for a new operator)." },
        publish: { type: "boolean", default: false },
      },
      required: ["operator_json"],
    },
    async run(a) {
      const { prepareOperator, writeOperator, setOperatorStatus } = require("../lib/operatorStore");
      const { regenerateOperator } = require("../ssr/generator");
      const { logAudit } = require("../auditLog");
      const p = await prepareOperator(jsonText(a.operator_json));
      if (p.errors.length) throw new ToolError(`Nothing was imported. Errors:\n- ${p.errors.join("\n- ")}`);
      const nowStamp = p.existing ? iso(p.existing.updated_at) : "";
      if (a.expected_updated_at !== undefined && str(a.expected_updated_at) !== nowStamp) throw new ToolError("The operator changed (or was created) after it was checked. Run check_operator_json again. Nothing was imported.");
      let created = false;
      if (p.changes.length) ({ created } = await writeOperator(p));
      let status = p.existing ? p.existing.status : "draft";
      if (a.publish === true && status !== "published") { await setOperatorStatus(p.doc.slug, "published"); status = "published"; }
      await logAudit(MCP_USER, created ? "create" : "update", "operator", p.doc.slug, `Claude (MCP) imported operator "${p.doc.data.name}" (${p.changes.length} field changes, ${status})`);
      const out = { imported: p.changes.length > 0, action: created ? "created" : "updated", status, slug: p.doc.slug, fieldsChanged: p.changes, warnings: p.warnings, matchedTours: p.matchedTours };
      if (status === "published") {
        const g = await regenerateOperator(p.doc.slug);
        Object.assign(out, { url: p.hasPublicPage ? `${siteUrl()}/operators/${p.doc.slug}` : null, tourPagesRebuilt: g.tourPages || 0, pageProblems: g.errors });
      }
      return out;
    },
  },
  {
    name: "set_operator_status",
    title: "Publish or unpublish an operator",
    description: "Publish an operator (company/venue page goes live at /operators/<slug>; its tours get the company strip) or switch it back to Draft (page removed, strips gone). Confirm with the owner before changing what is live.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: { type: "object", properties: { slug: { type: "string" }, status: { type: "string", enum: ["published", "draft"] } }, required: ["slug", "status"] },
    async run(a) {
      if (!["published", "draft"].includes(a.status)) throw new ToolError("status must be published or draft.");
      const { setOperatorStatus } = require("../lib/operatorStore");
      const { regenerateOperator } = require("../ssr/generator");
      const { logAudit } = require("../auditLog");
      let row;
      try { row = await setOperatorStatus(str(a.slug), a.status); }
      catch (e) { if (e.code === "42P01") throw new ToolError("The operators table does not exist yet. Run npm run migrate on the server."); throw e; }
      if (!row) throw new ToolError(`No operator with slug "${str(a.slug)}".`);
      const g = await regenerateOperator(row.slug);
      await logAudit(MCP_USER, "update", "operator", row.slug, `Claude (MCP) ${a.status === "published" ? "published" : "unpublished"} operator "${(row.data && row.data.name) || row.slug}"`);
      return { status: row.status, tourPagesRebuilt: g.tourPages || 0, pageProblems: g.errors };
    },
  },
  {
    name: "check_tour_json",
    title: "Check tour JSON (dry run)",
    description: "Validate a <slug>.tour.json exactly like Admin → Tours → Import JSON and report errors, warnings and every field that would change. Writes nothing. Always run this before import_tour_json.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: { tour_json: { type: "string", description: "The whole tour JSON document as text (schemaVersion, slug, island, priceFrom, durationMinutes, data)." } },
      required: ["tour_json"],
    },
    async run(a) {
      const { prepare } = require("./tourJsonImportRoutes");
      const p = await prepare(jsonText(a.tour_json));
      return {
        ok: p.errors.length === 0, errors: p.errors, warnings: p.warnings,
        ...(p.next ? {
          slug: p.next.slug, action: p.existing ? "update" : "create", currentStatus: p.existing ? p.existing.status : null,
          expectedUpdatedAt: p.existing ? iso(p.existing.updated_at) : "", imagesToDownload: p.toDownload.length,
          seoAfterImport: p.next.data.seo || null, changes: p.changes,
        } : {}),
      };
    },
  },
  {
    name: "import_tour_json",
    title: "Import tour JSON as Draft",
    description: "Create a tour, or update the tour with the same slug, from a tour JSON. With publish: true the tour goes live on tripreviewall.com right away (page regenerated); otherwise it is saved as Draft. Updating a published tour without publish: true would take it offline, so that is refused unless allow_unpublish is true. Pass expected_updated_at from check_tour_json when updating so a newer edit is never overwritten. Show the owner the check_tour_json result and get their OK before publishing.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        tour_json: { type: "string" },
        expected_updated_at: { type: "string", description: "expectedUpdatedAt from check_tour_json (empty string for a new tour)." },
        publish: { type: "boolean", default: false, description: "Publish right after importing (goes live)." },
        allow_unpublish: { type: "boolean", default: false, description: "Only with publish false: lets an update switch a live tour back to Draft (offline)." },
      },
      required: ["tour_json"],
    },
    async run(a) {
      const { prepare, writeImport } = require("./tourJsonImportRoutes");
      const { logAudit } = require("../auditLog");
      const p = await prepare(jsonText(a.tour_json));
      if (p.errors.length) throw new ToolError(`Nothing was imported. Errors:\n- ${p.errors.join("\n- ")}`);
      if (p.existing && p.existing.status === "published" && a.publish !== true && a.allow_unpublish !== true) {
        throw new ToolError(`"${p.next.slug}" is PUBLISHED. Importing as Draft would take the live page offline. Nothing was imported. Call again with publish: true to update the live page, or allow_unpublish: true to take it offline.`);
      }
      const nowStamp = p.existing ? iso(p.existing.updated_at) : "";
      if (a.expected_updated_at !== undefined && str(a.expected_updated_at) !== nowStamp) {
        throw new ToolError("The tour changed (or was created) after it was checked. Run check_tour_json again. Nothing was imported.");
      }
      if (!p.changes.length) {
        if (a.publish === true && p.existing && p.existing.status !== "published") return { imported: false, ...(await setTourStatus(p.next.slug, "published")) };
        return { imported: false, message: "No differences — nothing to import." };
      }
      let result;
      try { result = await writeImport(p, MCP_USER); } catch (e) { throw new ToolError((e.lines || [e.message]).join("\n")); }
      await logAudit(MCP_USER, p.existing ? "update" : "create", "tour", p.next.slug,
        `Claude (MCP) imported tour "${result.data.name || p.next.slug}" from JSON (${p.changes.length} field changes, saved as Draft)`);
      const out = {
        imported: true, action: result.created ? "created" : "updated", status: "draft", slug: p.next.slug,
        fieldsChanged: p.changes.length, imagesDownloaded: p.toDownload.length, warnings: p.warnings,
        adminEditUrl: `${siteUrl()}/admin/tours/${result.id}/edit`,
      };
      if (a.publish === true) Object.assign(out, await setTourStatus(p.next.slug, "published"));
      return out;
    },
  },
  {
    name: "create_post",
    title: "Create blog post",
    description: "Create a new blog article. The body is HTML. Saved as Draft unless publish is true, which puts it live on tripreviewall.com/blog/<slug> right away, or publish_at is given, which schedules it to go live later by itself (\"next\" = next free day, one post a day). Get the owner's OK on the final text before publishing or scheduling. The featured image is added in the admin or with add_image_from_url.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        slug: { type: "string", description: "Optional; made from the title when left out." },
        body_html: { type: "string", description: "Article body as HTML (h2/h3/p/ul/ol/a/img/table…)." },
        excerpt: { type: "string" },
        category: { type: "string", description: "One of the active blog categories." },
        topic: { type: "string", description: "One of the active topics (island), e.g. Oahu." },
        content_format: { type: "string", enum: ["listicle", "comparison", "deep_dive_review", "honest_take"], default: "listicle" },
        focus_keyphrase: { type: "string" },
        meta_title: { type: "string" },
        meta_description: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        related_tour_slug: { type: "string" },
        author_name: { type: "string" },
        read_time_minutes: { type: "integer", minimum: 1, maximum: 120 },
        publish: { type: "boolean", default: false, description: "Publish right away (goes live)." },
        publish_at: { type: "string", description: "Schedule instead of publishing now: \"next\" = the next day with no post yet, at the daily slot (7:00 AM Hawaii time by default), or a time such as \"2026-12-20T07:00\" (read as Hawaii time) or \"2026-12-20T17:00:00Z\". The post goes live by itself at that time, so get the owner's OK on the text first, as for publishing." },
      },
      required: ["title", "body_html"],
    },
    async run(a) {
      const { slugify } = require("../utils");
      const { isReservedSlug } = require("../ssr/generator");
      const { bodyToPostData, withSeoScores, cleanTopic, FORMATS } = require("./blogRoutes");
      const { listActiveTopicNames } = require("./topicsRoutes");
      const { listActiveCategoryNames } = require("./categoriesRoutes");
      const { usedKeyphrases } = require("../lib/seoPanel");
      const { logAudit } = require("../auditLog");

      const title = str(a.title);
      if (!title) throw new ToolError("title is required.");
      if (a.publish === true && str(a.publish_at)) throw new ToolError("Give either publish: true (live now) or publish_at (scheduled), not both. Nothing was created.");
      if (!str(a.body_html)) throw new ToolError("body_html is required.");
      const slug = slugify(a.slug || title);
      if (!slug) throw new ToolError("Could not make a valid slug — pass one.");
      if (isReservedSlug(slug)) throw new ToolError(`"${slug}" is a reserved page name — choose another slug.`);
      const exists = await db.query("SELECT 1 FROM posts WHERE slug = $1", [slug]);
      if (exists.rows.length) throw new ToolError(`A post with slug "${slug}" already exists. Nothing was created.`);

      const categories = await listActiveCategoryNames();
      const category = str(a.category) || null;
      if (category && !categories.includes(category)) throw new ToolError(`Unknown category "${category}". Active categories: ${categories.join(", ")}.`);
      const topics = await listActiveTopicNames();
      const topic = cleanTopic(a.topic, topics);
      if (str(a.topic) && !topic) throw new ToolError(`Unknown topic "${str(a.topic)}". Active topics: ${topics.join(", ")}.`);
      const contentFormat = FORMATS.includes(a.content_format) ? a.content_format : "listicle";
      const sched = str(a.publish_at) ? await resolvePublishAt(a.publish_at) : null;

      const form = {
        title, excerpt: a.excerpt, authorName: a.author_name, readTimeMinutes: a.read_time_minutes != null ? String(a.read_time_minutes) : "",
        body: a.body_html, bodyMode: "html", tags: Array.isArray(a.tags) ? a.tags.join(",") : "", relatedTourSlug: a.related_tour_slug,
        focusKeyphrase: a.focus_keyphrase, metaTitle: a.meta_title, metaDescription: a.meta_description,
      };
      const data = withSeoScores(bodyToPostData(form), slug, await usedKeyphrases(""));
      let id;
      try {
        const r = await db.query(
          `INSERT INTO posts (slug, status, category, island_tag, content_format, published_at, created_by, data)
           VALUES ($1, $2, $3, $4, $5, $6, NULL, $7) RETURNING id`,
          [slug, sched ? "scheduled" : "draft", category, topic, contentFormat, sched ? sched.date : null, JSON.stringify(data)]
        );
        id = r.rows[0].id;
      } catch (e) {
        throw new ToolError(e.code === "23505" ? `A post with slug "${slug}" already exists.` : `Database error: ${e.message}`);
      }
      await logAudit(MCP_USER, "create", "post", slug, sched
        ? `Claude (MCP) created post "${title}", scheduled for ${sched.hawaii}`
        : `Claude (MCP) created draft post "${title}"`);
      const out = { created: true, status: sched ? "scheduled" : "draft", slug, seo: data.seo || null, adminEditUrl: `${siteUrl()}/admin/posts/${id}/edit`, ...(sched ? sched.out : {}) };
      if (a.publish === true) Object.assign(out, await setPostStatus(slug, "published"));
      return out;
    },
  },
  {
    name: "update_post",
    title: "Update blog post",
    description: "Change fields of an existing blog article (only the fields given). If the post is live, the live page is rebuilt right away. publish_at schedules a draft (or moves a scheduled post to a new time); a live post can't be scheduled. Pass expected_updated_at (updatedAt from get_post) so a newer edit is never overwritten.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string" },
        expected_updated_at: { type: "string" },
        title: { type: "string" }, body_html: { type: "string" }, excerpt: { type: "string" },
        category: { type: "string" }, topic: { type: "string" },
        content_format: { type: "string", enum: ["listicle", "comparison", "deep_dive_review", "honest_take"] },
        focus_keyphrase: { type: "string" }, meta_title: { type: "string" }, meta_description: { type: "string" },
        tags: { type: "array", items: { type: "string" } }, related_tour_slug: { type: "string" },
        author_name: { type: "string" }, read_time_minutes: { type: "integer", minimum: 1, maximum: 120 },
        publish_at: { type: "string", description: "Schedule instead of publishing now: \"next\" = the next day with no post yet, at the daily slot (7:00 AM Hawaii time by default), or a time such as \"2026-12-20T07:00\" (read as Hawaii time) or \"2026-12-20T17:00:00Z\". The post goes live by itself at that time, so get the owner's OK on the text first, as for publishing." },
      },
      required: ["slug"],
    },
    async run(a) {
      const { withSeoScores, cleanTopic, FORMATS } = require("./blogRoutes");
      const { listActiveTopicNames } = require("./topicsRoutes");
      const { listActiveCategoryNames } = require("./categoriesRoutes");
      const { usedKeyphrases } = require("../lib/seoPanel");
      const { logAudit } = require("../auditLog");
      const r = await db.query("SELECT id, slug, status, category, island_tag, content_format, updated_at, data FROM posts WHERE slug = $1", [str(a.slug)]);
      if (!r.rows.length) throw new ToolError(`No post with slug "${str(a.slug)}".`);
      const post = r.rows[0];
      if (a.expected_updated_at !== undefined && str(a.expected_updated_at) !== iso(post.updated_at)) {
        throw new ToolError("The post changed after you read it. Call get_post again. Nothing was saved.");
      }
      const map = { title: "title", body_html: "body", excerpt: "excerpt", focus_keyphrase: "focusKeyphrase", meta_title: "metaTitle",
        meta_description: "metaDescription", related_tour_slug: "relatedTourSlug", author_name: "authorName", read_time_minutes: "readTimeMinutes" };
      const data = { ...(post.data || {}) };
      const changed = [];
      for (const [k, f] of Object.entries(map)) if (a[k] !== undefined) { data[f] = typeof a[k] === "string" ? a[k].trim() || (f === "title" || f === "body" ? data[f] : null) : a[k]; changed.push(k); }
      if (a.body_html !== undefined) data.bodyMode = "html";
      if (Array.isArray(a.tags)) { data.tags = a.tags.map(str).filter(Boolean); changed.push("tags"); }
      let category = post.category, topic = post.island_tag, format = post.content_format;
      if (a.category !== undefined) {
        const cats = await listActiveCategoryNames(); category = str(a.category) || null;
        if (category && !cats.includes(category) && category !== post.category) throw new ToolError(`Unknown category "${category}". Active categories: ${cats.join(", ")}.`);
        changed.push("category");
      }
      if (a.topic !== undefined) {
        const topics = await listActiveTopicNames(); topic = cleanTopic(a.topic, topics, post.island_tag);
        if (str(a.topic) && !topic) throw new ToolError(`Unknown topic "${str(a.topic)}". Active topics: ${topics.join(", ")}.`);
        changed.push("topic");
      }
      if (a.content_format !== undefined) { if (!FORMATS.includes(a.content_format)) throw new ToolError("Unknown content_format."); format = a.content_format; changed.push("content_format"); }
      let sched = null;
      if (str(a.publish_at)) {
        if (post.status === "published") throw new ToolError("This post is already live, so it can't be scheduled. Nothing was saved.");
        sched = await resolvePublishAt(a.publish_at, post.id);
        changed.push("publish_at");
      }
      if (!changed.length) return { updated: false, message: "No fields given — nothing changed." };
      const scored = withSeoScores(data, post.slug, await usedKeyphrases(`post:${post.id}`));
      const status = sched ? "scheduled" : post.status;
      await db.query(`UPDATE posts SET category = $1, island_tag = $2, content_format = $3, data = $4, updated_at = now(),
                      status = $6, published_at = CASE WHEN $6 = 'scheduled' AND $7::timestamptz IS NOT NULL THEN $7::timestamptz ELSE published_at END WHERE id = $5`,
        [category, topic, format, JSON.stringify(scored), post.id, status, sched ? sched.date : null]);
      await logAudit(MCP_USER, "update", "post", post.slug, `Claude (MCP) updated post "${scored.title || post.slug}" (${changed.join(", ")})${sched ? `, scheduled for ${sched.hawaii}` : ""}`);
      const out = { updated: true, slug: post.slug, status, fieldsChanged: changed, seo: scored.seo || null, ...(sched ? sched.out : {}) };
      if (post.status === "published") Object.assign(out, await rebuildPost(post.slug));
      return out;
    },
  },
  {
    name: "set_tour_status",
    title: "Publish or unpublish a tour",
    description: "Publish a tour (goes live at tripreviewall.com/tours/<slug>, listing pages rebuilt) or switch it back to Draft (taken offline). Confirm with the owner before changing what is live.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: { type: "object", properties: { slug: { type: "string" }, status: { type: "string", enum: ["published", "draft"] } }, required: ["slug", "status"] },
    async run(a) {
      if (!["published", "draft"].includes(a.status)) throw new ToolError("status must be published or draft.");
      return setTourStatus(str(a.slug), a.status);
    },
  },
  {
    name: "set_post_status",
    title: "Publish or unpublish a blog post",
    description: "Publish a blog article now (goes live at tripreviewall.com/blog/<slug>, listing pages rebuilt), schedule it (status scheduled + publish_at; goes live by itself then), or switch it back to Draft (taken offline, or taken out of the schedule). Confirm with the owner before changing what is live or scheduling.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string" },
        status: { type: "string", enum: ["published", "scheduled", "draft"] },
        publish_at: { type: "string", description: "For status scheduled; defaults to \"next\". Schedule instead of publishing now: \"next\" = the next day with no post yet, at the daily slot (7:00 AM Hawaii time by default), or a time such as \"2026-12-20T07:00\" (read as Hawaii time) or \"2026-12-20T17:00:00Z\". The post goes live by itself at that time, so get the owner's OK on the text first, as for publishing." },
      },
      required: ["slug", "status"],
    },
    async run(a) {
      if (!["published", "scheduled", "draft"].includes(a.status)) throw new ToolError("status must be published, scheduled or draft.");
      if (a.status === "scheduled") return schedulePost(str(a.slug), a.publish_at);
      return setPostStatus(str(a.slug), a.status);
    },
  },
  {
    name: "add_image_from_url",
    title: "Add image from URL",
    description: "Download an image from a public https URL, convert it to WebP and save it on tripreviewall.com (/uploads/media/). target tour_gallery adds it to a tour's gallery (position start makes it the main photo), post_featured sets a blog post's featured image, media_only just saves it and returns the site URL (e.g. to use in update_post body_html). If the tour or post is live, its page is rebuilt right away, so show the owner the image and get their OK before changing a live page. Only use images the operator or the owner has the right to use.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        image_url: { type: "string", description: "Public https:// URL of the image (jpg, png, webp, gif…)." },
        target: { type: "string", enum: ["tour_gallery", "post_featured", "media_only"], default: "media_only" },
        slug: { type: "string", description: "Tour slug (tour_gallery) or post slug (post_featured)." },
        position: { type: "string", enum: ["end", "start"], default: "end", description: "tour_gallery only: start = becomes the main (first) photo." },
        name: { type: "string", description: "Short words for the file name, e.g. 'mauka luau fire knife'. Defaults to the slug." },
        expected_updated_at: { type: "string", description: "updatedAt from get_tour / get_post; refused if the item changed since." },
      },
      required: ["image_url"],
    },
    async run(a) {
      const { fetchAndConvertToWebp } = require("../upload");
      const { logAudit } = require("../auditLog");
      const imageUrl = str(a.image_url);
      if (!/^https:\/\//i.test(imageUrl)) throw new ToolError("image_url must be a public https:// URL.");
      const target = a.target || "media_only";
      if (!["tour_gallery", "post_featured", "media_only"].includes(target)) throw new ToolError("target must be tour_gallery, post_featured or media_only.");
      const slug = str(a.slug);
      if (target !== "media_only" && !slug) throw new ToolError(`slug is required for ${target}.`);

      let row = null;
      if (target !== "media_only") {
        const table = target === "tour_gallery" ? "tours" : "posts";
        const cols = table === "tours" ? "id, slug, status, island, price_from, updated_at, data"
          : "id, slug, status, category, island_tag, content_format, published_at, updated_at, data";
        row = (await db.query(`SELECT ${cols} FROM ${table} WHERE slug = $1`, [slug])).rows[0];
        if (!row) throw new ToolError(`No ${table === "tours" ? "tour" : "post"} with slug "${slug}". Nothing was downloaded.`);
        if (a.expected_updated_at !== undefined && str(a.expected_updated_at) !== iso(row.updated_at)) {
          throw new ToolError(`"${slug}" changed after you read it. Read it again. Nothing was changed.`);
        }
      }

      // Same source already on this tour's gallery: don't download it twice.
      const data = (row && row.data) || {};
      const sources = data.galleryImportSources || {};
      if (target === "tour_gallery" && sources[imageUrl] && (data.gallery || []).includes(sources[imageUrl])) {
        return { added: false, message: "This image is already in the tour's gallery.", siteUrl: sources[imageUrl], gallery: data.gallery };
      }

      let saved;
      try { saved = await fetchAndConvertToWebp(imageUrl, str(a.name) || slug || "image"); }
      catch (e) { throw new ToolError(`Could not download the image: ${e.message} Nothing was changed.`); }
      const out = { added: true, target, siteUrl: saved, absoluteUrl: `${siteUrl()}${saved}` };

      if (target === "media_only") {
        await logAudit(MCP_USER, "create", "media", saved, `Claude (MCP) imported image from URL ${imageUrl.slice(0, 120)}`);
        return out;
      }

      if (target === "tour_gallery") {
        const gallery = (data.gallery || []).filter((g) => g !== saved);
        data.gallery = a.position === "start" ? [saved, ...gallery] : [...gallery, saved];
        data.galleryImportSources = { ...sources, [imageUrl]: saved };
        await db.query("UPDATE tours SET data = $1, updated_at = now() WHERE id = $2", [JSON.stringify(data), row.id]);
        await logAudit(MCP_USER, "update", "tour", slug, `Claude (MCP) added a gallery image from URL to tour "${data.name || slug}"`);
        out.gallery = data.gallery;
        if (row.status === "published") {
          const { generateTourFile, regenerateListingPages } = require("../ssr/generator");
          const problems = [];
          genProblems(problems, await generateTourFile({ slug: row.slug, status: row.status, island: row.island, price_from: row.price_from, data }));
          genProblems(problems, await regenerateListingPages());
          Object.assign(out, { live: true, url: `${siteUrl()}/tours/${slug}`, pageProblems: problems });
        } else out.live = false;
        return out;
      }

      out.previousImage = data.featuredImage || null;
      data.featuredImage = saved;
      await db.query("UPDATE posts SET data = $1, updated_at = now() WHERE id = $2", [JSON.stringify(data), row.id]);
      await logAudit(MCP_USER, "update", "post", slug, `Claude (MCP) set the featured image of post "${data.title || slug}" from URL`);
      if (row.status === "published") Object.assign(out, { live: true }, await rebuildPost(slug));
      else out.live = false;
      return out;
    },
  },
];

// Read-only Google Search Console + GA4 tools (need GOOGLE_SA_KEY_FILE etc. in .env)
TOOLS.push(...require("./mcpGoogleTools")(ToolError));
TOOLS.push(...require("./mcpGoogleAdsWrite")(ToolError, MCP_USER));

/* ---------- publish helpers (same steps as saving the admin edit forms) ---------- */
function genProblems(list, result) {
  if (!result) return;
  if (result.error) list.push(result.error);
  if (Array.isArray(result.errors)) list.push(...result.errors);
}

async function setTourStatus(slug, status) {
  const { generateTourFile, removeTourFile, regenerateListingPages } = require("../ssr/generator");
  const { logAudit } = require("../auditLog");
  const r = await db.query(
    `UPDATE tours SET status = $2, published_at = CASE WHEN $2 = 'published' AND published_at IS NULL THEN now() ELSE published_at END, updated_at = now()
     WHERE slug = $1 RETURNING slug, status, island, price_from, data`, [slug, status]);
  if (!r.rows.length) throw new ToolError(`No tour with slug "${slug}".`);
  const row = r.rows[0]; const problems = [];
  if (status === "published") genProblems(problems, await generateTourFile(row)); else removeTourFile(slug);
  genProblems(problems, await regenerateListingPages());
  await logAudit(MCP_USER, "update", "tour", slug, `Claude (MCP) ${status === "published" ? "published" : "unpublished"} tour "${(row.data && row.data.name) || slug}"`);
  return {
    status, url: status === "published" ? `${siteUrl()}/tours/${slug}` : null,
    pageProblems: problems, ...(problems.length ? { note: "Saved, but the public page was not fully rebuilt. Run npm run regenerate-all on the server." } : {}),
  };
}

async function rebuildPost(slug) {
  const { generatePostFile, regenerateListingPages } = require("../ssr/generator");
  const fresh = await db.query("SELECT slug, status, category, island_tag, content_format, published_at, updated_at, data FROM posts WHERE slug = $1", [slug]);
  const problems = [];
  genProblems(problems, await generatePostFile(fresh.rows[0]));
  genProblems(problems, await regenerateListingPages());
  return { url: `${siteUrl()}/blog/${slug}`, pageProblems: problems };
}

async function setPostStatus(slug, status) {
  const { removePostFile, regenerateListingPages } = require("../ssr/generator");
  const { logAudit } = require("../auditLog");
  const r = await db.query(
    `UPDATE posts SET status = $2,
       published_at = CASE WHEN $2 = 'published' AND (published_at IS NULL OR status = 'scheduled') THEN now()
                           WHEN $2 = 'draft' AND status = 'scheduled' THEN NULL
                           ELSE published_at END,
       updated_at = now()
     WHERE slug = $1 RETURNING slug, data`, [slug, status]);
  if (!r.rows.length) throw new ToolError(`No post with slug "${slug}".`);
  let out;
  if (status === "published") out = await rebuildPost(slug);
  else { removePostFile(slug); const problems = []; genProblems(problems, await regenerateListingPages()); out = { url: null, pageProblems: problems }; }
  await logAudit(MCP_USER, "update", "post", slug, `Claude (MCP) ${status === "published" ? "published" : "unpublished"} post "${(r.rows[0].data && r.rows[0].data.title) || slug}"`);
  return { status, ...out };
}

/** scheduledFor fields for a post row that is scheduled. */
function scheduledFields(r) {
  if (r.status !== "scheduled") return {};
  const { formatHst } = require("../lib/postSchedule");
  return { scheduledFor: iso(r.published_at), scheduledForHawaii: formatHst(r.published_at) };
}

/** Reads publish_at ("next" or a time) into a future Date, with a same-day warning. */
async function resolvePublishAt(value, postId = null) {
  const schedule = require("../lib/postSchedule");
  const parsed = schedule.parsePublishAt(value);
  if (!parsed) throw new ToolError(`publish_at "${str(value)}" isn't a time. Use "next" or e.g. "2026-12-20T07:00" (Hawaii time). Nothing was saved.`);
  const date = parsed.next ? schedule.nextFreeSlot(await schedule.takenDays(postId)) : parsed.date;
  if (date.getTime() <= Date.now() + 60 * 1000) throw new ToolError(`publish_at ${iso(date)} has already passed. Use a later time, or publish now. Nothing was saved.`);
  const other = await schedule.sameDayPost(date, postId);
  const hawaii = schedule.formatHst(date);
  return {
    date, hawaii,
    out: {
      scheduledFor: iso(date), scheduledForHawaii: hawaii,
      ...(other ? { sameDayWarning: `"${other.title || other.slug}" also goes out that day (${schedule.formatHst(other.published_at)}). Use publish_at "next" to keep one post a day.` } : {}),
    },
  };
}

async function schedulePost(slug, publishAt) {
  const { removePostFile, regenerateListingPages } = require("../ssr/generator");
  const { logAudit } = require("../auditLog");
  const r = await db.query("SELECT id, status, data FROM posts WHERE slug = $1", [slug]);
  if (!r.rows.length) throw new ToolError(`No post with slug "${slug}".`);
  const post = r.rows[0];
  const sched = await resolvePublishAt(str(publishAt) || "next", post.id);
  await db.query("UPDATE posts SET status = 'scheduled', published_at = $2, updated_at = now() WHERE id = $1", [post.id, sched.date]);
  const problems = [];
  if (post.status === "published") { removePostFile(slug); genProblems(problems, await regenerateListingPages()); }
  await logAudit(MCP_USER, "update", "post", slug, `Claude (MCP) scheduled post "${(post.data && post.data.title) || slug}" for ${sched.hawaii}${post.status === "published" ? " (taken offline until then)" : ""}`);
  return { status: "scheduled", slug, ...sched.out, ...(post.status === "published" ? { note: "This post was live; it is offline until the scheduled time." } : {}), pageProblems: problems };
}

function siteUrl() { return (process.env.SITE_URL || "https://tripreviewall.com").replace(/\/+$/, ""); }

/** Claude sometimes sends the JSON as an object instead of text — accept both. */
function jsonText(v) { return typeof v === "string" ? v : JSON.stringify(v == null ? "" : v); }

/* ---------- JSON-RPC ---------- */
const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id === undefined ? null : id, error: { code, message } });

async function handleMessage(msg) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg && msg.id, -32600, "Invalid Request");
  const isNotification = msg.id === undefined || msg.id === null;
  const ok = (result) => (isNotification ? null : { jsonrpc: "2.0", id: msg.id, result });

  switch (msg.method) {
    case "initialize": {
      const asked = msg.params && msg.params.protocolVersion;
      return ok({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "tripreviewall-admin", title: "Tripreviewall Admin", version: "0.1.0" },
        instructions: "Admin data of tripreviewall.com, an honest Hawaii tour review site earning affiliate commission (FareHarbor 15%, Tripadvisor 8%, GetYourGuide 8%). Site content is US English. Read tools are safe. Run check_tour_json before import_tour_json, and check_operator_json before import_operator_json. Publishing (publish: true, set_*_status) changes the live site: show the owner what will go live and get their OK first. Scheduling a blog post (publish_at, set_post_status scheduled) puts it live later without another check, so it needs the same OK; use publish_at \"next\" to queue posts one a day (get_publishing_schedule shows the queue). Nothing can be deleted through this connector. search_console_*, analytics_* and the read google_ads_* tools read Google Search Console, GA4 and Google Ads data. Google Ads write tools (google_ads_create_search_campaign, google_ads_set_status, google_ads_set_campaign_budget, google_ads_mutate) default to validate_only: true (dry run); new campaigns are always PAUSED; nothing can be removed. Turning ads ON (ENABLED) spends the owner's money: only with the owner's explicit OK, passed as owner_approved: true.",
      });
    }
    case "ping": return ok({});
    case "tools/list":
      return ok({ tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call": {
      const name = msg.params && msg.params.name;
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${name}`);
      const args = (msg.params && msg.params.arguments) || {};
      try {
        const out = await tool.run(args);
        return ok({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false });
      } catch (e) {
        if (!(e instanceof ToolError)) console.error(`[mcp] ${name} failed:`, e.message);
        return ok({ content: [{ type: "text", text: e instanceof ToolError ? e.message : `Server error: ${e.message}` }], isError: true });
      }
    }
    default:
      if (msg.method.startsWith("notifications/")) return null;
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

/* ---------- HTTP ---------- */
async function handle(req, res) {
  if (!process.env.MCP_TOKEN) return sendJson(res, 404, { error: "Not found." });
  if (!tokenOk(req)) return sendJson(res, 401, { error: "Missing or wrong MCP token." }, { "WWW-Authenticate": 'Bearer realm="tripreviewall-mcp"' });
  if (req.method === "DELETE") { res.writeHead(204); return res.end(); } // stateless: no session to end
  if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." }, { Allow: "POST, DELETE" });

  let parsed;
  try { parsed = JSON.parse(await readBody(req)); } catch (e) { return sendJson(res, 400, rpcError(null, -32700, `Parse error: ${e.message}`)); }

  const batch = Array.isArray(parsed);
  const replies = (await Promise.all((batch ? parsed : [parsed]).map(handleMessage))).filter(Boolean);
  if (!replies.length) { res.writeHead(202); return res.end(); }
  sendJson(res, 200, batch ? replies : replies[0]);
}

module.exports = { handle, handleMessage, TOOLS, tokenOk };
