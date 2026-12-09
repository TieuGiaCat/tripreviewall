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

test("google_ads_list_accounts and google_ads_performance", async () => {
  setEnv();
  await withFetch((url, init) => {
    if (tokenOk(url)) return tokenOk(url);
    if (url.endsWith("customers:listAccessibleCustomers")) return [200, { resourceNames: ["customers/1234567890"] }];
    const q = JSON.parse(init.body).query;
    if (/FROM customer$/.test(q)) return [200, { results: [{ customer: { id: "1234567890", descriptiveName: "Mauka", currencyCode: "USD", timeZone: "Pacific/Honolulu", manager: true, status: "ENABLED" } }] }];
    if (/FROM customer_client/.test(q)) return [200, { results: [{ customerClient: { id: "5555555555", descriptiveName: "Ads 01", currencyCode: "USD", timeZone: "Pacific/Honolulu", manager: false, status: "ENABLED", level: "1" } }] }];
    return [200, { results: [{ campaign: { id: "9", name: "Luau Search", status: "ENABLED", advertisingChannelType: "SEARCH" },
      metrics: { impressions: "1000", clicks: "50", costMicros: "25000000", conversions: 2, conversionsValue: 300 } }] }];
  }, async (calls) => {
    const l = await mcp.handleMessage(rpc("google_ads_list_accounts", {}));
    assert.strictEqual(l.result.isError, false, l.result.content[0].text);
    assert.deepStrictEqual(l.result.structuredContent.accounts, [
      { customerId: "1234567890", loginCustomerId: "1234567890", name: "Mauka", currency: "USD", timeZone: "Pacific/Honolulu", manager: true, status: "ENABLED" },
      { customerId: "5555555555", loginCustomerId: "1234567890", name: "Ads 01", currency: "USD", timeZone: "Pacific/Honolulu", manager: false, status: "ENABLED" },
    ]);
    assert.ok(calls.filter((c) => c.url.endsWith("googleAds:search")).every((c) => c.init.headers["login-customer-id"] === "1234567890"));
    assert.ok(calls.find((c) => c.url.includes("oauth2")).init.body.toString().length > 0);
    const p = await mcp.handleMessage(rpc("google_ads_performance", { customer_id: "123-456-7890", start_date: "2026-11-01", end_date: "2026-11-30", campaign_name_contains: "Lu'au_%", login_customer_id: "111-222-3333" }));
    assert.strictEqual(p.result.isError, false, p.result.content[0].text);
    assert.deepStrictEqual(p.result.structuredContent.rows[0], { campaignId: "9", campaign: "Luau Search", status: "ENABLED", channel: "SEARCH", impressions: 1000, clicks: 50, cost: 25, ctrPercent: 5, avgCpc: 0.5, conversions: 2, conversionValue: 300, costPerConversion: 12.5 });
    const last = calls[calls.length - 1];
    assert.strictEqual(last.url, "https://googleads.googleapis.com/v26/customers/1234567890/googleAds:search");
    assert.strictEqual(last.init.headers["login-customer-id"], "1112223333");
    const q = JSON.parse(last.init.body).query;
    assert.match(q, /segments\.date BETWEEN '2026-11-01' AND '2026-11-30'/);
    assert.match(q, /campaign\.name LIKE '%Luau\[_\]\[%\]%'/);
    const bad = await mcp.handleMessage(rpc("google_ads_query", { customer_id: "1234567890", query: "DELETE everything" }));
    assert.strictEqual(bad.result.isError, true);
  });
});

test("Google Ads errors explain project access and account users", async () => {
  setEnv();
  await withFetch((url) => tokenOk(url) || [403, { error: { message: "denied", details: [{ errors: [{ errorCode: { authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" } }] }] } }], async () => {
    const r = await mcp.handleMessage(rpc("google_ads_list_accounts", {}));
    assert.match(r.result.content[0].text, /Explorer or Basic access/);
  });
  await withFetch((url) => tokenOk(url) || [403, { error: { message: "denied", details: [{ errors: [{ errorCode: { authenticationError: "NOT_ADS_USER" } }] }] } }], async () => {
    const r = await mcp.handleMessage(rpc("google_ads_performance", { customer_id: "1234567890" }));
    assert.match(r.result.content[0].text, /Access and security/);
    assert.match(r.result.content[0].text, /NOT_ADS_USER/);
  });
});
