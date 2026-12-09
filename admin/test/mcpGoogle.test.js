require("./helpers");
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const mcp = require("../src/routes/mcpRoute");
const google = require("../src/lib/googleApis");
const { toDate } = require("../src/routes/mcpGoogleTools");

const rpc = (name, args) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = "claude-reader@test-proj.iam.gserviceaccount.com";
const keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sa-")), "key.json");
fs.writeFileSync(keyFile, JSON.stringify({ client_email: SA, private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }));

/** Replace global fetch; handler(url, init) returns [status, body]. */
async function withFetch(handler, fn) {
  const orig = global.fetch; const calls = [];
  global.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const [status, body] = await handler(String(url), init);
    return { ok: status < 400, status, statusText: "x", json: async () => body };
  };
  try { await fn(calls); } finally { global.fetch = orig; }
}
const tokenOk = (url) => (url.includes("oauth2.googleapis.com/token") ? [200, { access_token: "ya29.test", expires_in: 3600 }] : null);

function setEnv() {
  process.env.GOOGLE_SA_KEY_FILE = keyFile;
  process.env.GA4_PROPERTY_ID = "123456789";
  delete process.env.GSC_SITE_URL;
  google._resetForTests();
}

test("google tools are listed and explain missing setup", async () => {
  const names = mcp.TOOLS.map((t) => t.name);
  for (const n of ["search_console_performance", "search_console_inspect_url", "search_console_sitemaps", "analytics_report", "analytics_realtime"]) assert.ok(names.includes(n), n);
  assert.ok(mcp.TOOLS.filter((t) => /^(search_console|analytics_)/.test(t.name)).every((t) => t.annotations.readOnlyHint));
  delete process.env.GOOGLE_SA_KEY_FILE; google._resetForTests();
  const r = await mcp.handleMessage(rpc("search_console_sitemaps", {}));
  assert.strictEqual(r.result.isError, true);
  assert.match(r.result.content[0].text, /GOOGLE_SA_KEY_FILE/);
  process.env.GOOGLE_SA_KEY_FILE = keyFile; delete process.env.GA4_PROPERTY_ID; google._resetForTests();
  const g = await mcp.handleMessage(rpc("analytics_report", {}));
  assert.match(g.result.content[0].text, /GA4_PROPERTY_ID/);
});

test("signed JWT verifies with the service-account key", () => {
  const jwt = google.signJwt({ client_email: SA, private_key: privateKey }, google.SCOPES.gsc, 1000);
  const [h, c, s] = jwt.split(".");
  assert.ok(crypto.createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s, "base64url")));
  const claims = JSON.parse(Buffer.from(c, "base64url"));
  assert.deepStrictEqual(claims, { iss: SA, scope: google.SCOPES.gsc, aud: "https://oauth2.googleapis.com/token", iat: 1000, exp: 4600 });
});

test("search_console_performance builds the query and maps rows; token is cached", async () => {
  setEnv();
  await withFetch((url) => tokenOk(url) || [200, { rows: [{ keys: ["oahu luau", "https://tripreviewall.com/tours/x"], clicks: 3, impressions: 120, ctr: 0.025, position: 7.345 }] }], async (calls) => {
    const args = { start_date: "2026-11-01", end_date: "2026-11-28", dimensions: ["query", "page"], filters: [{ dimension: "page", operator: "contains", value: "/tours/" }], row_limit: 10 };
    const r = await mcp.handleMessage(rpc("search_console_performance", args));
    assert.strictEqual(r.result.isError, false, r.result.content[0].text);
    const out = r.result.structuredContent;
    assert.deepStrictEqual(out.rows[0], { query: "oahu luau", page: "https://tripreviewall.com/tours/x", clicks: 3, impressions: 120, ctrPercent: 2.5, position: 7.3 });
    const api = calls[1];
    assert.strictEqual(api.url, "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Atripreviewall.com/searchAnalytics/query");
    assert.strictEqual(api.init.headers.Authorization, "Bearer ya29.test");
    const body = JSON.parse(api.init.body);
    assert.deepStrictEqual(body.dimensionFilterGroups, [{ groupType: "and", filters: [{ dimension: "page", operator: "contains", expression: "/tours/" }] }]);
    assert.strictEqual(body.rowLimit, 10);
    await mcp.handleMessage(rpc("search_console_sitemaps", {}));
    assert.strictEqual(calls.filter((c) => c.url.includes("oauth2")).length, 1, "token reused");
  });
});

test("analytics_report sends a GA4 runReport and flattens rows", async () => {
  setEnv();
  await withFetch((url) => tokenOk(url) || [200, {
    rowCount: 1, dimensionHeaders: [{ name: "pagePath" }], metricHeaders: [{ name: "screenPageViews" }, { name: "engagementRate" }],
    rows: [{ dimensionValues: [{ value: "/tours/x" }], metricValues: [{ value: "42" }, { value: "0.61234567" }] }],
  }], async (calls) => {
    const r = await mcp.handleMessage(rpc("analytics_report", { metrics: ["screenPageViews", "engagementRate"], filters: [{ dimension: "pagePath", operator: "begins_with", value: "/tours/" }] }));
    assert.strictEqual(r.result.isError, false, r.result.content[0].text);
    assert.deepStrictEqual(r.result.structuredContent.rows, [{ pagePath: "/tours/x", screenPageViews: 42, engagementRate: 0.6123 }]);
    const api = calls.find((c) => c.url.includes("analyticsdata"));
    assert.strictEqual(api.url, "https://analyticsdata.googleapis.com/v1beta/properties/123456789:runReport");
    const body = JSON.parse(api.init.body);
    assert.deepStrictEqual(body.dimensionFilter, { filter: { fieldName: "pagePath", stringFilter: { matchType: "BEGINS_WITH", value: "/tours/", caseSensitive: false } } });
    assert.deepStrictEqual(body.orderBys, [{ metric: { metricName: "screenPageViews" }, desc: true }]);
  });
});

test("a 403 from Google tells which account needs access", async () => {
  setEnv();
  await withFetch((url) => tokenOk(url) || [403, { error: { message: "User does not have sufficient permission" } }], async () => {
    const r = await mcp.handleMessage(rpc("search_console_sitemaps", {}));
    assert.strictEqual(r.result.isError, true);
    assert.match(r.result.content[0].text, new RegExp(SA.replace(/\./g, "\\.")));
    assert.match(r.result.content[0].text, /Users and permissions/);
  });
});

test("relative dates", () => {
  assert.strictEqual(toDate("2026-01-02"), "2026-01-02");
  assert.match(toDate("7daysAgo"), /^\d{4}-\d{2}-\d{2}$/);
  assert.strictEqual(toDate("garbage"), null);
});

test("OAuth refresh token is used when GOOGLE_OAUTH_TOKEN_FILE is set", async () => {
  const tf = path.join(path.dirname(keyFile), "oauth.json");
  fs.writeFileSync(tf, JSON.stringify({ client_id: "cid", client_secret: "csec", refresh_token: "1//rt" }));
  setEnv(); process.env.GOOGLE_OAUTH_TOKEN_FILE = tf;
  try {
    await withFetch((url) => tokenOk(url) || [200, { sitemap: [{ path: "https://tripreviewall.com/sitemap.xml" }] }], async (calls) => {
      const r = await mcp.handleMessage(rpc("search_console_sitemaps", {}));
      assert.strictEqual(r.result.isError, false, r.result.content[0].text);
      const form = new URLSearchParams(String(calls[0].init.body));
      assert.strictEqual(form.get("grant_type"), "refresh_token");
      assert.strictEqual(form.get("refresh_token"), "1//rt");
      await mcp.handleMessage(rpc("analytics_realtime", {}));
      assert.strictEqual(calls.filter((c) => c.url.includes("oauth2")).length, 1, "one token for both APIs");
    });
    await withFetch((url) => (url.includes("oauth2") ? [400, { error: "invalid_grant" }] : [200, {}]), async () => {
      google._resetForTests();
      const r = await mcp.handleMessage(rpc("search_console_sitemaps", {}));
      assert.match(r.result.content[0].text, /google-login again/);
    });
  } finally { delete process.env.GOOGLE_OAUTH_TOKEN_FILE; }
});

test("google-login accepts the pasted localhost address or a bare code", () => {
  const { codeFrom, readClient } = require("../src/google-login");
  assert.strictEqual(codeFrom("http://localhost/?code=4%2F0Abc&scope=x"), "4/0Abc");
  assert.strictEqual(codeFrom("4%2F0Abc"), "4/0Abc");
  assert.throws(() => codeFrom("http://localhost/?error=access_denied"), /access_denied/);
  const cf = path.join(path.dirname(keyFile), "client.json");
  fs.writeFileSync(cf, JSON.stringify({ installed: { client_id: "a", client_secret: "b" } }));
  assert.deepStrictEqual(readClient(cf), { client_id: "a", client_secret: "b" });
});
