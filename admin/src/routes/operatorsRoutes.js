/**
 * Admin → Operators: tour companies, shows and venues.
 * List + a JSON editor (same format as <slug>.operator.json and the /mcp
 * tools), with a check before anything is saved and publish/unpublish.
 * Data contract: src/lib/operators.js.
 */
const db = require("../db");
const { logAudit } = require("../auditLog");
const { readFormBody, esc } = require("../utils");
const { layout } = require("../render");
const { normalizeOperator, toursForOperator, hasPage, PAGE_TYPES } = require("../lib/operators");
const { prepareOperator, writeOperator, setOperatorStatus } = require("../lib/operatorStore");

const TYPE_LABEL = { company: "Company", venue: "Venue", show: "Show", single: "Single tour" };

function send(res, status, title, user, body) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(layout({ title, activeNav: "operators", user, body }));
}

const TEMPLATE = JSON.stringify({
  schemaVersion: 1,
  slug: "",
  data: {
    name: "", aliases: [], pageType: "company", island: "Kauai", city: "",
    tagline: "", intro: "", facts: [], ratings: [],
    review: { methodology: "", praise: [], complaints: [] },
    tours: [], compareColumns: [], chooser: [],
    policies: { cancellation: "", checkIn: "", ages: "", weather: "" },
    faq: [], contact: { website: "", phone: "", email: "", address: "" }, sources: [],
    seo: { metaTitle: null, metaDescription: null, focusKeyphrase: null, index: null },
    marketing: { brandKeywords: [], fareharborShortname: "", landingPath: "", adsCampaigns: [], notes: "" },
    updatedOn: "", confidence: "",
  },
}, null, 2);

async function listOperators(req, res, user) {
  let rows = [], dbError = null, tours = [];
  try {
    rows = (await db.query(`SELECT id, slug, status, updated_at, data FROM operators ORDER BY slug`)).rows;
    tours = (await db.query(`SELECT slug, status, data FROM tours`)).rows.map((r) => ({ slug: r.slug, status: r.status, company: (r.data || {}).company || "", operatorSlug: (r.data || {}).operatorSlug || "", priceFrom: null }));
  } catch (err) {
    dbError = err.code === "42P01" ? "The operators table does not exist yet. Run npm run migrate." : err.message;
  }
  const ops = rows.map((r) => ({ id: r.id, ...normalizeOperator(r) }));
  const body = `
    <div class="page-head-row"><h1 class="page-title">Operators</h1><a href="/admin/operators/new" class="btn btn-primary">New operator</a></div>
    <p class="page-sub">One record per company, show or venue. Company and venue operators get a public page at /operators/&lt;slug&gt;; every operator adds a company line and "More from…" to its tour pages. Tours join by matching company name (or an alias), or by data.operatorSlug on the tour.</p>
    ${dbError ? `<div class="alert alert-error">${esc(dbError)}</div>` : ""}
    ${!dbError && !ops.length ? `<p class="hint">No operators yet. Claude adds them with the /mcp tools (check_operator_json → import_operator_json), or click New operator.</p>` : ""}
    ${ops.length ? `<table class="data-table">
      <thead><tr><th>Operator</th><th>Type</th><th>Island</th><th>Tours</th><th>Status</th><th>Updated</th><th></th></tr></thead>
      <tbody>${ops.map((op) => {
        const mine = toursForOperator(op, tours, ops);
        return `<tr>
          <td><a href="/admin/operators/${op.id}/edit">${esc(op.name)}</a><div class="hint">${esc(op.slug)}</div></td>
          <td>${esc(TYPE_LABEL[op.pageType] || op.pageType)}</td>
          <td>${esc(op.island || "—")}</td>
          <td>${mine.filter((t) => t.status === "published").length} live${mine.length > mine.filter((t) => t.status === "published").length ? ` · ${mine.length} total` : ""}</td>
          <td>${op.status === "published" ? "Published" : "Draft"}</td>
          <td>${op.updatedAt ? new Date(op.updatedAt).toLocaleDateString() : ""}</td>
          <td class="row-actions"><a href="/admin/operators/${op.id}/edit" class="btn btn-secondary btn-sm">Edit</a>${op.status === "published" && hasPage(op) ? ` <a href="/operators/${esc(op.slug)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">View</a>` : ""}</td>
        </tr>`;
      }).join("")}</tbody>
    </table>` : ""}`;
  send(res, 200, "Operators", user, body);
}

function editorHtml({ id, status, json, errors = [], warnings = [], notice = "", matched = null }) {
  const action = id ? `/admin/operators/${id}/edit` : "/admin/operators/new";
  return `
    <h1 class="page-title">${id ? "Edit operator" : "New operator"}</h1>
    <p class="page-sub">The whole record as JSON. Page types: ${PAGE_TYPES.map((t) => `<code>${t}</code>`).join(", ")}. Field guide: src/lib/operators.js and the project file operators/README.md.${id ? ` Status: <strong>${status === "published" ? "Published" : "Draft"}</strong>.` : ""}</p>
    ${notice ? `<div class="alert alert-success">${esc(notice)}</div>` : ""}
    ${errors.length ? `<div class="alert alert-error">${errors.map(esc).join("<br>")}</div>` : ""}
    ${warnings.length ? `<div class="alert alert-warning">${warnings.map(esc).join("<br>")}</div>` : ""}
    ${matched ? `<p class="hint">Tours that join this operator: ${matched.length ? matched.map((t) => `${esc(t.slug)} (${esc(t.status)})`).join(", ") : "none"}</p>` : ""}
    <form method="POST" action="${action}">
      <div class="form-card">
        <div class="form-field"><label for="op-json">Operator JSON</label>
          <textarea id="op-json" name="json" spellcheck="false" style="min-height:520px;font-family:ui-monospace,Menlo,monospace;font-size:13px;">${esc(json)}</textarea>
        </div>
      </div>
      <div class="form-actions">
        <button type="submit" name="do" value="check" class="btn btn-secondary">Check only</button>
        <button type="submit" name="do" value="save" class="btn btn-primary">Save${status === "published" ? " and update live pages" : " as draft"}</button>
        ${id ? (status === "published"
          ? `<button type="submit" name="do" value="unpublish" class="btn btn-secondary">Unpublish</button>`
          : `<button type="submit" name="do" value="publish" class="btn btn-secondary">Save and publish</button>`) : ""}
        <a href="/admin/operators" class="btn btn-secondary">Back</a>
      </div>
    </form>`;
}

async function loadById(id) {
  return (await db.query(`SELECT id, slug, status, updated_at, data FROM operators WHERE id = $1`, [id])).rows[0] || null;
}

async function newOperatorForm(req, res, user) {
  send(res, 200, "New operator", user, editorHtml({ json: TEMPLATE }));
}

async function editOperatorForm(req, res, user, id) {
  let row;
  try { row = await loadById(id); } catch (err) { return send(res, 500, "Error", user, `<div class="alert alert-error">Database error: ${esc(err.message)}</div>`); }
  if (!row) return send(res, 404, "Not found", user, `<div class="alert alert-error">Operator not found.</div>`);
  const json = JSON.stringify({ schemaVersion: 1, slug: row.slug, data: row.data || {} }, null, 2);
  const url = new URL(req.url, "http://x");
  send(res, 200, "Edit operator", user, editorHtml({ id, status: row.status, json, notice: url.searchParams.get("saved") ? "Saved." : "" }));
}

async function saveOperator(req, res, user, id) {
  const { regenerateOperator } = require("../ssr/generator");
  let body;
  try { body = await readFormBody(req); } catch (err) { res.writeHead(400); return res.end("Malformed request."); }
  const json = String(body.json || "");
  const act = String(body.do || "save");
  let row = null;
  if (id) {
    row = await loadById(id).catch(() => null);
    if (!row) return send(res, 404, "Not found", user, `<div class="alert alert-error">Operator not found.</div>`);
  }
  const status = row ? row.status : "draft";

  if (act === "unpublish" && row) {
    await setOperatorStatus(row.slug, "draft");
    const g = await regenerateOperator(row.slug);
    await logAudit(user, "update", "operator", row.slug, `Unpublished operator "${(row.data || {}).name || row.slug}"`);
    if (!g.ok) return send(res, 200, "Edit operator", user, editorHtml({ id, status: "draft", json, errors: g.errors }));
    res.writeHead(302, { Location: `/admin/operators/${id}/edit?saved=1` }); return res.end();
  }

  let p;
  try { p = await prepareOperator(json); } catch (err) { return send(res, 500, "Error", user, `<div class="alert alert-error">Database error: ${esc(err.message)}</div>`); }
  if (!p.errors.length && row && p.doc.slug !== row.slug) p.errors.push(`slug: this record is "${row.slug}"; the slug can't be changed here.`);
  if (!p.errors.length && !row && p.existing) p.errors.push(`slug: an operator "${p.doc.slug}" already exists — edit that one instead.`);
  if (p.errors.length || act === "check") {
    return send(res, p.errors.length ? 400 : 200, id ? "Edit operator" : "New operator", user,
      editorHtml({ id, status, json, errors: p.errors, warnings: p.warnings, notice: !p.errors.length ? `Check passed. ${p.changes.length} field(s) would change.` : "", matched: p.matchedTours }));
  }

  const { created } = p.changes.length ? await writeOperator(p) : { created: false };
  let newStatus = status;
  if (act === "publish") { await setOperatorStatus(p.doc.slug, "published"); newStatus = "published"; }
  await logAudit(user, created ? "create" : "update", "operator", p.doc.slug, `${created ? "Created" : "Updated"} operator "${p.doc.data.name}"${act === "publish" ? " and published it" : ""}`);
  if (newStatus === "published") {
    const g = await regenerateOperator(p.doc.slug);
    if (!g.ok) return send(res, 200, "Edit operator", user, editorHtml({ id, status: newStatus, json, errors: ["Saved, but some pages were not rebuilt:", ...g.errors] }));
  }
  const fresh = (await db.query(`SELECT id FROM operators WHERE slug = $1`, [p.doc.slug])).rows[0];
  res.writeHead(302, { Location: `/admin/operators/${fresh.id}/edit?saved=1` });
  res.end();
}

module.exports = { listOperators, newOperatorForm, editOperatorForm, saveOperator };
