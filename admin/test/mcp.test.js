require("./helpers");
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const db = require("../src/db");
const mcp = require("../src/routes/mcpRoute");

const TOKEN = "test-token-123";

function start() {
  const server = http.createServer((req, res) => mcp.handle(req, res));
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
}
async function call(server, body, { token = TOKEN, method = "POST" } = {}) {
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method, headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const rpc = (method, params, id = 1) => ({ jsonrpc: "2.0", id, method, params });

test("endpoint is off without MCP_TOKEN, and rejects a wrong token", async () => {
  const server = await start();
  try {
    delete process.env.MCP_TOKEN;
    assert.strictEqual((await call(server, rpc("ping"))).status, 404);
    process.env.MCP_TOKEN = TOKEN;
    assert.strictEqual((await call(server, rpc("ping"), { token: "wrong" })).status, 401);
    assert.strictEqual((await call(server, rpc("ping"), { token: null })).status, 401);
    assert.strictEqual((await call(server, null, { method: "GET" })).status, 405);
  } finally { server.close(); }
});

test("initialize, notifications and tools/list", async () => {
  process.env.MCP_TOKEN = TOKEN;
  const server = await start();
  try {
    const init = await call(server, rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }));
    assert.strictEqual(init.status, 200);
    assert.strictEqual(init.json.result.protocolVersion, "2025-06-18");
    assert.ok(init.json.result.capabilities.tools);
    const note = await call(server, { jsonrpc: "2.0", method: "notifications/initialized" });
    assert.strictEqual(note.status, 202);
    const list = await call(server, rpc("tools/list", {}, 2));
    const names = list.json.result.tools.map((t) => t.name);
    for (const n of ["list_tours", "get_tour", "check_tour_json", "import_tour_json", "create_post", "update_post", "set_tour_status", "set_post_status"]) assert.ok(names.includes(n), n);
    assert.ok(list.json.result.tools.every((t) => t.inputSchema && t.inputSchema.type === "object" && !t.run));
    assert.ok(!names.some((n) => /delete/.test(n)), "no delete tools");
    const unknown = await call(server, rpc("nope/nope"));
    assert.strictEqual(unknown.json.error.code, -32601);
  } finally { server.close(); }
});

test("list_tours maps rows and uses parameters, never string-built input", async () => {
  const orig = db.query; const seen = [];
  db.query = async (sql, params) => {
    seen.push({ sql, params });
    if (/COUNT/.test(sql)) return { rows: [{ n: "1" }] };
    return { rows: [{ slug: "mauka-warriors-luau", status: "published", island: "Oahu", price_from: "147.34", updated_at: new Date("2026-11-27"), published_at: null, name: "Mauka Warriors Luau", company: "Mauka", tour_type: "Luau", agg: 4.8, cnt: 900 }] };
  };
  try {
    const r = await mcp.handleMessage(rpc("tools/call", { name: "list_tours", arguments: { island: "Oahu'; DROP TABLE tours;--", status: "published" } }));
    assert.strictEqual(r.result.isError, false);
    const out = r.result.structuredContent;
    assert.strictEqual(out.total, 1);
    assert.strictEqual(out.tours[0].priceFrom, 147.34);
    assert.strictEqual(out.tours[0].rating, 4.8);
    assert.strictEqual(out.tours[0].reviewCount, 900);
    assert.strictEqual(out.tours[0].url, "https://tripreviewall.com/tours/mauka-warriors-luau");
    assert.ok(!seen[0].sql.includes("DROP"));
    assert.ok(seen[0].params.includes("Oahu'; DROP TABLE tours;--"));
  } finally { db.query = orig; }
});

test("get_tour / set_tour_status report a missing slug as a tool error", async () => {
  const orig = db.query; db.query = async () => ({ rows: [] });
  try {
    for (const [name, args] of [["get_tour", { slug: "x" }], ["set_tour_status", { slug: "x", status: "published" }], ["set_post_status", { slug: "x", status: "draft" }]]) {
      const r = await mcp.handleMessage(rpc("tools/call", { name, arguments: args }));
      assert.strictEqual(r.result.isError, true, name);
      assert.match(r.result.content[0].text, /No (tour|post) with slug/);
    }
  } finally { db.query = orig; }
});

test("import_tour_json refuses to take a live tour offline", async () => {
  const FH = "https://fareharbor.com/embeds/book/op/items/1/?asn=fhdn&asn-ref=popotours&ref=tripreviewall";
  const doc = { schemaVersion: 1, slug: "test-luau", island: "Oahu", priceFrom: 100, durationMinutes: 240,
    data: { name: "Test Luau Changed", company: "Test Co", tourType: "Luau", durationLabel: "4 hours", fareharborRegularLink: FH } };
  const orig = db.query;
  db.query = async () => ({ rows: [{ id: "1", slug: "test-luau", status: "published", island: "Oahu", price_from: 100, duration_minutes: 240, updated_at: new Date(), data: { name: "Test Luau" } }] });
  try {
    const r = await mcp.handleMessage(rpc("tools/call", { name: "import_tour_json", arguments: { tour_json: JSON.stringify(doc) } }));
    assert.strictEqual(r.result.isError, true);
    assert.match(r.result.content[0].text, /PUBLISHED/);
    const check = await mcp.handleMessage(rpc("tools/call", { name: "check_tour_json", arguments: { tour_json: doc } }));
    assert.strictEqual(check.result.structuredContent.ok, true);
    assert.strictEqual(check.result.structuredContent.action, "update");
    assert.ok(check.result.structuredContent.changes.some((c) => c.field === "data.name" || /name/.test(c.field)));
  } finally { db.query = orig; }
});
