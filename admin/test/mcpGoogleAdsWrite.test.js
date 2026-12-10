require("./helpers");
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const mcp = require("../src/routes/mcpRoute");
const google = require("../src/lib/googleApis");
const { buildCampaignOperations, guardRawOperations, parseSchedule } = require("../src/routes/mcpGoogleAdsWrite");

const PLAN = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "mauka-ads.plan.json"), "utf8"));
const clone = () => JSON.parse(JSON.stringify(PLAN));
const rpc = (name, args) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sa-")), "key.json");
fs.writeFileSync(keyFile, JSON.stringify({ client_email: "w@p.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }));

async function withFetch(handler, fn) {
  const orig = global.fetch; const calls = [];
  global.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("oauth2.googleapis.com/token")) return { ok: true, status: 200, json: async () => ({ access_token: "t", expires_in: 3600 }) };
    const [status, body] = await handler(String(url), init);
    return { ok: status < 400, status, statusText: "x", json: async () => body };
  };
  try { await fn(calls); } finally { global.fetch = orig; }
}
function setEnv() { process.env.GOOGLE_SA_KEY_FILE = keyFile; delete process.env.GOOGLE_ADS_MAX_DAILY_BUDGET; delete process.env.GOOGLE_ADS_MAX_CPC; google._resetForTests(); }

test("Mauka plan builds a clean, paused, linked operation list", () => {
  const b = buildCampaignOperations("7808871217", clone());
  assert.deepStrictEqual(b.problems, []);
  const kinds = (k) => b.ops.filter((o) => o[k]);
  const camp = kinds("campaignOperation")[0].campaignOperation.create;
  assert.strictEqual(camp.status, "PAUSED");
  assert.strictEqual(camp.advertisingChannelType, "SEARCH");
  assert.strictEqual(camp.containsEuPoliticalAdvertising, "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING");
  assert.deepStrictEqual(camp.networkSettings, { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false });
  assert.strictEqual(camp.geoTargetTypeSetting.positiveGeoTargetType, "PRESENCE");
  assert.strictEqual(kinds("campaignBudgetOperation")[0].campaignBudgetOperation.create.amountMicros, "25000000");
  // budget is created before the campaign that links to it
  assert.ok(b.ops.indexOf(kinds("campaignBudgetOperation")[0]) < b.ops.indexOf(kinds("campaignOperation")[0]));
  const crit = kinds("campaignCriterionOperation").map((o) => o.campaignCriterionOperation.create);
  assert.strictEqual(crit.filter((c) => c.adSchedule).length, 7);
  assert.deepStrictEqual(crit.filter((c) => c.location).map((c) => c.location.geoTargetConstant), ["geoTargetConstants/2840", "geoTargetConstants/2124"]);
  assert.deepStrictEqual(crit.find((c) => c.language).language, { languageConstant: "languageConstants/1000" });
  assert.strictEqual(crit.filter((c) => c.negative).length, PLAN.campaignNegatives.length);
  assert.strictEqual(kinds("adGroupOperation").length, 4);
  const ads = kinds("adGroupAdOperation").map((o) => o.adGroupAdOperation.create);
  assert.strictEqual(ads.length, 8);
  assert.strictEqual(ads.filter((a) => a.status === "PAUSED").length, 4);
  assert.ok(ads.every((a) => a.ad.responsiveSearchAd.headlines.length === 15 && a.ad.finalUrls[0] === PLAN.campaign.finalUrl));
  assert.strictEqual(kinds("campaignAssetOperation").length, PLAN.sitelinks.length + PLAN.callouts.length);
  // every temp id used as a link was created earlier in the list
  const created = new Set(); 
  for (const op of b.ops) {
    const body = Object.values(op)[0].create;
    for (const k of ["campaign", "adGroup", "campaignBudget", "asset"]) if (body[k]) assert.ok(created.has(body[k]), `${k} ${body[k]} used before created`);
    if (body.resourceName) created.add(body.resourceName);
  }
  assert.ok(b.ops.every((o) => !JSON.stringify(o).includes('"remove"')));
});

test("plan problems are caught before anything is sent", () => {
  const p = clone();
  p.campaign.budget = 500; p.adGroups[0].maxCpc = 9; p.adGroups[0].headlines[0] = "This headline is far too long for Google Ads";
  p.backupAd.headlines[0] = "Mauka Luau Honest Review"; p.campaign.locations = [];
  p.adGroups[1].keywords.push(p.adGroups[1].keywords[0]);
  const { problems } = buildCampaignOperations("1", p);
  for (const re of [/above the server cap/, /maxCpc 9 is above the cap 1.2/, /max 30/, /operator terms/, /locations is empty/, /duplicate keyword/]) assert.ok(problems.some((x) => re.test(x)), `${re}: ${problems.join(" | ")}`);
  const bad = []; parseSchedule("(Funday[06:00-22:10])", bad);
  assert.strictEqual(bad.length, 2);
});

test("raw mutate guard: no remove, no ENABLED by update, campaigns paused", () => {
  assert.deepStrictEqual(guardRawOperations([{ adGroupCriterionOperation: { create: { adGroup: "customers/1/adGroups/2", keyword: { text: "x", matchType: "PHRASE" } } } }]), []);
  assert.match(guardRawOperations([{ campaignOperation: { remove: "customers/1/campaigns/2" } }])[0], /remove/);
  assert.match(guardRawOperations([{ adGroupOperation: { update: { resourceName: "customers/1/adGroups/2", status: "ENABLED" }, updateMask: "status" } }])[0], /set_status/);
  assert.match(guardRawOperations([{ campaignOperation: { create: { name: "x", status: "ENABLED" } } }])[0], /PAUSED/);
  const op = { campaignOperation: { create: { name: "x" } } }; guardRawOperations([op]);
  assert.strictEqual(op.campaignOperation.create.status, "PAUSED");
});

test("create_search_campaign: dry run by default, refuses duplicates, real write returns id", async () => {
  setEnv();
  let existing = false;
  await withFetch((url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith("googleAds:search")) return [200, { results: existing ? [{ campaign: { id: "77", status: "PAUSED" } }] : [] }];
    if (url.endsWith("googleAds:mutate")) return [200, body.validateOnly ? {} : { mutateOperationResponses: [{ campaignBudgetResult: { resourceName: "customers/7808871217/campaignBudgets/5" } }, { campaignResult: { resourceName: "customers/7808871217/campaigns/123" } }] }];
    return [404, {}];
  }, async (calls) => {
    const args = { customer_id: "780-887-1217", login_customer_id: "465-101-8268", plan: JSON.stringify(PLAN), campaign_name: "TEST Mauka" };
    const dry = await mcp.handleMessage(rpc("google_ads_create_search_campaign", args));
    assert.strictEqual(dry.result.isError, false, dry.result.content[0].text);
    assert.strictEqual(dry.result.structuredContent.validateOnly, true);
    const m = calls.find((c) => c.url.endsWith("googleAds:mutate"));
    assert.strictEqual(m.url, "https://googleads.googleapis.com/v26/customers/7808871217/googleAds:mutate");
    assert.strictEqual(m.init.headers["login-customer-id"], "4651018268");
    assert.strictEqual(JSON.parse(m.init.body).validateOnly, true);
    assert.match(JSON.parse(calls.find((c) => c.url.endsWith("googleAds:search")).init.body).query, /campaign.name = 'TEST Mauka'/);
    const real = await mcp.handleMessage(rpc("google_ads_create_search_campaign", { ...args, validate_only: false }));
    assert.strictEqual(real.result.structuredContent.campaignId, "123");
    assert.strictEqual(real.result.structuredContent.status, "PAUSED");
    existing = true;
    const dup = await mcp.handleMessage(rpc("google_ads_create_search_campaign", args));
    assert.strictEqual(dup.result.isError, true);
    assert.match(dup.result.content[0].text, /already exists/);
  });
});

test("set_status needs owner_approved to enable; budget cap", async () => {
  setEnv();
  await withFetch((url, init) => {
    if (url.endsWith("googleAds:search")) return [200, { results: [{ campaign: { name: "TEST Mauka", campaignBudget: "customers/1234567/campaignBudgets/5" }, campaignBudget: { amountMicros: "25000000", explicitlyShared: false } }] }];
    return [200, {}];
  }, async (calls) => {
    const no = await mcp.handleMessage(rpc("google_ads_set_status", { customer_id: "1234567", level: "campaign", ids: ["123"], status: "ENABLED" }));
    assert.strictEqual(no.result.isError, true);
    assert.strictEqual(calls.length, 0);
    const yes = await mcp.handleMessage(rpc("google_ads_set_status", { customer_id: "1234567", level: "ad", ids: ["9~10"], status: "ENABLED", owner_approved: true }));
    assert.strictEqual(yes.result.isError, false, yes.result.content[0].text);
    const body = JSON.parse(calls[calls.length - 1].init.body);
    assert.deepStrictEqual(body.mutateOperations[0], { adGroupAdOperation: { update: { resourceName: "customers/1234567/adGroupAds/9~10", status: "ENABLED" }, updateMask: "status" } });
    assert.strictEqual(body.validateOnly, true);
    const big = await mcp.handleMessage(rpc("google_ads_set_campaign_budget", { customer_id: "1234567", campaign_id: "123", daily_budget: 80 }));
    assert.match(big.result.content[0].text, /above the server cap/);
    const ok = await mcp.handleMessage(rpc("google_ads_set_campaign_budget", { customer_id: "1234567", campaign_id: "123", daily_budget: 10 }));
    assert.deepStrictEqual({ before: ok.result.structuredContent.before, after: ok.result.structuredContent.after }, { before: 25, after: 10 });
  });
});
