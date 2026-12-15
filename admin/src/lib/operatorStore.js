/**
 * Operator reads/writes shared by Admin → Operators and the /mcp tools.
 * An import replaces the whole data object (the file is the full record);
 * status is changed only by setOperatorStatus.
 */
const db = require("../db");
const { validateOperatorJson, normalizeOperator, toursForOperator, hasPage } = require("./operators");

function parseJsonText(text) {
  try { return { doc: JSON.parse(String(text || "")) }; } catch (e) { return { error: `Not valid JSON: ${e.message}` }; }
}

/** Dry run: validation + what would change. */
async function prepareOperator(text) {
  const { doc, error } = parseJsonText(text);
  if (error) return { errors: [error], warnings: [] };
  const slugs = new Set((await db.query(`SELECT slug FROM tours`)).rows.map((r) => r.slug));
  const { errors, warnings } = validateOperatorJson(doc, { tourSlugs: slugs });
  if (errors.length) return { errors, warnings };
  let existing = null;
  try { existing = (await db.query(`SELECT id, slug, status, updated_at, data FROM operators WHERE slug = $1`, [doc.slug])).rows[0] || null; }
  catch (e) { if (e.code === "42P01") return { errors: ["The operators table does not exist yet. Run npm run migrate on the server."], warnings }; throw e; }
  const before = (existing && existing.data) || {};
  const changes = [...new Set([...Object.keys(before), ...Object.keys(doc.data)])]
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(doc.data[k]));
  // Tours that would join this operator (published or not), to catch a name mismatch early.
  const op = normalizeOperator({ slug: doc.slug, status: "published", data: doc.data });
  const tr = await db.query(`SELECT slug, status, data FROM tours`);
  const matched = toursForOperator(op, tr.rows.map((r) => ({ slug: r.slug, status: r.status, company: (r.data || {}).company || "", operatorSlug: (r.data || {}).operatorSlug || "", priceFrom: null })), [op]);
  if (!matched.length) warnings.push(`No tour joins this operator: set tours' data.company to "${op.name}", add their company name to data.aliases, or set data.operatorSlug on the tours.`);
  return { errors, warnings, doc, existing, changes, matchedTours: matched.map((t) => ({ slug: t.slug, status: t.status })), hasPublicPage: hasPage(op) };
}

async function writeOperator(p) {
  if (p.existing) {
    await db.query(`UPDATE operators SET data = $1, updated_at = now() WHERE id = $2`, [JSON.stringify(p.doc.data), p.existing.id]);
    return { created: false };
  }
  await db.query(`INSERT INTO operators (slug, status, data) VALUES ($1, 'draft', $2)`, [p.doc.slug, JSON.stringify(p.doc.data)]);
  return { created: true };
}

async function setOperatorStatus(slug, status) {
  const r = await db.query(
    `UPDATE operators SET status = $2, published_at = CASE WHEN $2 = 'published' AND published_at IS NULL THEN now() ELSE published_at END, updated_at = now()
     WHERE slug = $1 RETURNING slug, status, data`, [slug, status]);
  return r.rows[0] || null;
}

module.exports = { prepareOperator, writeOperator, setOperatorStatus, parseJsonText };
