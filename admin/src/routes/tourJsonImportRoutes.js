/**
 * Admin → Tours → Import JSON.
 *
 *   GET  /admin/tours/import-json          form (upload a .json file or paste it)
 *   POST /admin/tours/import-json          check only: validation errors/warnings + change report, nothing written
 *   POST /admin/tours/import-json/apply    write it (re-checks everything first)
 *
 * Creates the tour or updates the one with the same slug. Always saves as
 * Draft — a published tour that is re-imported goes offline until it is
 * published again from the edit form. Format and rules: lib/tourJson.js.
 */
const fs = require("fs");
const db = require("../db"); // db.query (not destructured) so tests can stub it
const { readFormBody, esc } = require("../utils");
const { layout } = require("../render");
const { removeTourFile, isReservedSlug, regenerateListingPages } = require("../ssr/generator");
const { logAudit } = require("../auditLog");
const { validateTourJson, mergeTourData, diffTour } = require("../lib/tourJson");
const { tourSeoScores, computeAggregate } = require("./toursRoutes");

const MAX_BYTES = 1024 * 1024; // 1 MB is far more than one tour needs

/* ---------- input ---------- */
function readJsonUpload(req) {
  const { formidable } = require("formidable"); // loaded here so tests can require this file without it
  return new Promise((resolve, reject) => {
    const form = formidable({ multiples: false, maxFileSize: MAX_BYTES, maxFieldsSize: MAX_BYTES });
    form.parse(req, (err, fields, files) => {
      if (err) return reject(new Error(/maxFileSize|maxFieldsSize/i.test(err.message) ? "The JSON is larger than 1 MB." : err.message));
      const file = Array.isArray(files.jsonFile) ? files.jsonFile[0] : files.jsonFile;
      if (file && file.filepath && file.size > 0) {
        try { const t = fs.readFileSync(file.filepath, "utf8"); fs.unlink(file.filepath, () => {}); return resolve(t); } catch (e) { return reject(e); }
      }
      const pasted = Array.isArray(fields.jsonText) ? fields.jsonText[0] : fields.jsonText;
      resolve(String(pasted || ""));
    });
  });
}

function parseJson(text) {
  const clean = String(text || "").replace(/^﻿/, "").trim();
  if (!clean) return { error: "No JSON was uploaded or pasted." };
  try { return { doc: JSON.parse(clean) }; } catch (e) {
    const m = /position (\d+)/.exec(e.message);
    if (m) { const before = clean.slice(0, Number(m[1])); const line = before.split("\n").length; return { error: `Not valid JSON (line ${line}): ${e.message}` }; }
    return { error: `Not valid JSON: ${e.message}` };
  }
}

/* ---------- core: build the row the import would write ---------- */
async function prepare(text) {
  const { doc, error } = parseJson(text);
  if (error) return { errors: [error], warnings: [] };
  const { errors, warnings } = validateTourJson(doc, { isReservedSlug });
  if (errors.length) return { errors, warnings, doc };

  const r = await db.query("SELECT id, slug, status, island, price_from, duration_minutes, updated_at, data FROM tours WHERE slug = $1", [doc.slug]);
  const existing = r.rows[0] || null;
  const exData = (existing && existing.data) || {};
  const sources = exData.galleryImportSources || {};

  // Gallery: already-downloaded sources map to their local copy; new ones are fetched on apply.
  const fileGallery = Array.isArray(doc.data.gallery) ? doc.data.gallery : null;
  const toDownload = fileGallery ? fileGallery.filter((g) => /^https:\/\//i.test(g) && !sources[g]) : [];
  const resolvedPreview = fileGallery ? fileGallery.map((g) => sources[g] || g) : null;

  const data = mergeTourData(exData, doc.data, resolvedPreview);
  const agg = computeAggregate(data.ratingsBySource || {});
  if (agg) { data.aggregatedRating = agg.aggregatedRating; data.reviewCountTotal = agg.reviewCountTotal; }
  data.seo = tourSeoScores(data, doc.slug);

  const next = {
    slug: doc.slug, status: "draft",
    island: doc.island !== undefined ? doc.island : existing ? existing.island : null,
    price_from: doc.priceFrom !== undefined ? doc.priceFrom : existing && existing.price_from != null ? Number(existing.price_from) : null,
    duration_minutes: doc.durationMinutes !== undefined ? doc.durationMinutes : existing ? existing.duration_minutes : null,
    data,
  };
  if (existing && existing.status === "published") warnings.unshift("This tour is PUBLISHED. Importing switches it to Draft and takes the live page offline until you publish it again.");
  if (toDownload.length) warnings.push(`${toDownload.length} gallery image(s) will be downloaded and saved to /uploads/ when you confirm.`);

  return { errors: [], warnings, doc, existing, next, toDownload, changes: diffTour(existing, next) };
}

/* ---------- views ---------- */
function formHtml({ errors = [], warnings = [], text = "" } = {}) {
  return `
    <h1 class="page-title">Import Tour from JSON</h1>
    <p class="page-sub">One tour per file. Creates a new tour, or updates the tour with the same <code>slug</code>. The tour is always saved as <strong>Draft</strong>. You see every change before anything is written.</p>
    ${errors.length ? `<div class="alert alert-error"><strong>${errors.length} problem(s) — nothing was imported:</strong><br>${errors.map(esc).join("<br>")}</div>` : ""}
    ${warnings.length ? `<div class="alert" style="background:#fff8e1;border:1px solid #f0c36d;color:#7a5a00;">⚠ ${warnings.map(esc).join("<br>⚠ ")}</div>` : ""}
    <div class="form-card">
      <form method="POST" action="/admin/tours/import-json" enctype="multipart/form-data">
        <div class="form-field"><label>JSON file (<code>&lt;slug&gt;.tour.json</code>)</label><input type="file" name="jsonFile" accept=".json,application/json"></div>
        <div class="form-field"><label>…or paste the JSON</label><textarea name="jsonText" rows="14" style="font-family:monospace;font-size:12px;">${esc(text)}</textarea></div>
        <button type="submit" class="btn btn-primary">Check file</button>
        <a href="/admin/tours" class="btn btn-secondary">Cancel</a>
      </form>
    </div>
    <div class="form-card">
      <h2>Format</h2>
      <p class="hint">Top level: <code>schemaVersion</code> (1), <code>slug</code>, <code>island</code>, <code>priceFrom</code>, <code>durationMinutes</code>, <code>data</code>. <code>data</code> uses the same field names as the tour record (name, company, content, packages, bookingLinks, ratingsBySource, ratingDistribution, gallery…). Fields you leave out keep their current value. <code>status</code>, <code>seo</code>, <code>aggregatedRating</code> and <code>reviewCountTotal</code> are set by the admin. Unknown field names are rejected so typos never pass silently. FareHarbor links must carry our affiliate IDs.</p>
    </div>`;
}

function previewHtml(p, text) {
  const isNew = !p.existing;
  const rows = p.changes.map((c) => `<tr><td><code>${esc(c.field)}</code></td><td>${esc(c.kind)}</td><td style="max-width:320px;word-break:break-word;">${esc(c.before)}</td><td style="max-width:320px;word-break:break-word;">${esc(c.after)}</td></tr>`).join("");
  return `
    <h1 class="page-title">Check result — ${esc(p.next.data.name || p.next.slug)}</h1>
    <p class="page-sub">${isNew ? `A <strong>new</strong> tour will be created at <code>/tours/${esc(p.next.slug)}</code>.` : `The existing tour <code>${esc(p.next.slug)}</code> will be <strong>updated</strong>.`} Saved as <strong>Draft</strong>. Nothing has been written yet.</p>
    <div class="alert alert-success">No blocking errors. ${p.changes.length} field(s) will change.</div>
    ${p.warnings.length ? `<div class="alert" style="background:#fff8e1;border:1px solid #f0c36d;color:#7a5a00;">⚠ ${p.warnings.map(esc).join("<br>⚠ ")}</div>` : ""}
    <div class="form-card">
      <h2>Changes</h2>
      ${p.changes.length ? `<div class="table-scroll"><table class="data-table"><thead><tr><th>Field</th><th>Change</th><th>Now</th><th>After import</th></tr></thead><tbody>${rows}</tbody></table></div>` : "<p>No differences — importing would change nothing.</p>"}
      <p class="hint">SEO traffic lights after import: ${esc(JSON.stringify(p.next.data.seo || {}))}</p>
    </div>
    <form method="POST" action="/admin/tours/import-json/apply">
      <textarea name="jsonText" hidden>${esc(text)}</textarea>
      <input type="hidden" name="expectedUpdatedAt" value="${esc(p.existing ? new Date(p.existing.updated_at).toISOString() : "")}">
      <button type="submit" class="btn btn-primary"${p.changes.length ? "" : " disabled"}>Confirm import (save as Draft)</button>
      <a href="/admin/tours/import-json" class="btn btn-secondary">Back</a>
    </form>`;
}

function send(res, status, user, body) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(layout({ title: "Import Tour JSON", activeNav: "tours", user, body }));
}

/* ---------- write: shared by the admin form and the MCP endpoint ---------- */
/**
 * Writes a prepare() result (no errors) as a Draft. Downloads new gallery
 * images first; if any fails, nothing is written. Throws an Error (with
 * optional .lines for the form) on failure. Does not write the audit log.
 * user.userId may be null (MCP).
 */
async function writeImport(p, user) {
  // Download new gallery images first; if any fails, nothing is written.
  const sources = { ...((p.existing && p.existing.data && p.existing.data.galleryImportSources) || {}) };
  if (p.toDownload.length) {
    const { fetchAndConvertToWebp } = require("../upload");
    const failed = [];
    for (const url of p.toDownload) {
      try { sources[url] = await fetchAndConvertToWebp(url, p.next.slug); } catch (e) { failed.push(`${url}: ${e.message}`); }
    }
    if (failed.length) { const e = new Error("Some gallery images could not be downloaded — nothing was imported."); e.lines = ["Some gallery images could not be downloaded — nothing was imported:", ...failed]; throw e; }
  }
  const data = p.next.data;
  if (Array.isArray(p.doc.data.gallery)) {
    const resolved = p.doc.data.gallery.map((g) => sources[g] || g);
    const kept = (p.existing && p.existing.data && p.existing.data.gallery || []).filter((g) => !resolved.includes(g));
    data.gallery = [...resolved, ...kept];
  }
  data.galleryImportSources = sources;

  let id;
  try {
    if (p.existing) {
      await db.query(
        `UPDATE tours SET status = 'draft', island = $1, price_from = $2, duration_minutes = $3, data = $4, updated_at = now() WHERE id = $5`,
        [p.next.island, p.next.price_from, p.next.duration_minutes, JSON.stringify(data), p.existing.id]
      );
      id = p.existing.id;
      if (p.existing.status === "published") { removeTourFile(p.next.slug); await regenerateListingPages(); }
    } else {
      const r = await db.query(
        `INSERT INTO tours (slug, status, island, price_from, duration_minutes, created_by, data) VALUES ($1, 'draft', $2, $3, $4, $5, $6) RETURNING id`,
        [p.next.slug, p.next.island, p.next.price_from, p.next.duration_minutes, user.userId, JSON.stringify(data)]
      );
      id = r.rows[0].id;
    }
  } catch (e) {
    throw new Error(e.code === "23505" ? "A tour with this slug was created in the meantime — check the file again." : `Database error: ${e.message}`);
  }

  return { id, data, created: !p.existing };
}

/* ---------- handlers ---------- */
async function showImportJsonForm(req, res, user) { send(res, 200, user, formHtml()); }

async function previewImportJson(req, res, user) {
  let text;
  try { text = await readJsonUpload(req); } catch (e) { return send(res, 400, user, formHtml({ errors: [`Could not read the upload: ${e.message}`] })); }
  let p;
  try { p = await prepare(text); } catch (e) { return send(res, 500, user, formHtml({ errors: [`Database error: ${e.message}`], text })); }
  if (p.errors.length) return send(res, 400, user, formHtml({ errors: p.errors, warnings: p.warnings, text }));
  send(res, 200, user, previewHtml(p, text));
}

async function applyImportJson(req, res, user) {
  let body;
  try { body = await readFormBody(req); } catch (e) { return send(res, 400, user, formHtml({ errors: ["Malformed request."] })); }
  const text = body.jsonText || "";
  let p;
  try { p = await prepare(text); } catch (e) { return send(res, 500, user, formHtml({ errors: [`Database error: ${e.message}`], text })); }
  if (p.errors.length) return send(res, 400, user, formHtml({ errors: p.errors, warnings: p.warnings, text }));

  // Someone saved the tour between "Check" and "Confirm" → start over instead of overwriting their edit.
  const nowStamp = p.existing ? new Date(p.existing.updated_at).toISOString() : "";
  if ((body.expectedUpdatedAt || "") !== nowStamp) {
    return send(res, 409, user, formHtml({ errors: ["The tour changed (or was created) after you checked the file. Check the file again to see the current differences."], text }));
  }

  let result;
  try { result = await writeImport(p, user); } catch (e) { return send(res, 400, user, formHtml({ errors: e.lines || [e.message], text })); }
  const { id, data } = result;

  await logAudit(user, p.existing ? "update" : "create", "tour", p.next.slug, `Imported tour "${data.name || p.next.slug}" from JSON (${p.changes.length} field changes, saved as Draft)`);
  send(res, 200, user, `
    <h1 class="page-title">Imported — ${esc(data.name || p.next.slug)}</h1>
    <div class="alert alert-success">${p.existing ? "Updated" : "Created"} as <strong>Draft</strong> with ${p.changes.length} field change(s).${p.toDownload.length ? ` ${p.toDownload.length} image(s) downloaded.` : ""}</div>
    <a href="/admin/tours/${esc(id)}/edit" class="btn btn-primary">Open the tour to review and publish</a>
    <a href="/admin/tours" class="btn btn-secondary">Back to Tours</a>`);
}

module.exports = { showImportJsonForm, previewImportJson, applyImportJson, prepare, parseJson, writeImport };
