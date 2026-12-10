/**
 * Google Ads WRITE tools for the MCP endpoint (see mcpRoute.js).
 *
 * Safety rules, enforced here (not only in the tool descriptions):
 *  - validate_only defaults to TRUE: Google checks the whole change and nothing is saved.
 *    A real write needs validate_only: false.
 *  - New campaigns are always created PAUSED. Turning anything ON (ENABLED) only goes
 *    through google_ads_set_status with owner_approved: true.
 *  - Nothing can be removed (no "remove" operations).
 *  - Daily budget and CPC caps: GOOGLE_ADS_MAX_DAILY_BUDGET (default 50) and
 *    GOOGLE_ADS_MAX_CPC (default 3), in the account currency.
 *  - Every real write is logged in the Audit Log as "claude-mcp" (target type google_ads).
 *  - One googleAds:mutate request per call = atomic: all of it is saved or none of it.
 */
const google = require("../lib/googleApis");
const { adsBase, adsHeaders, customerId, adsSearch } = require("./mcpGoogleTools");

const str = (v) => (v == null ? "" : String(v)).trim();
const digits = (v) => str(v).replace(/[^0-9]/g, "");
const micros = (n) => String(Math.round(Number(n) * 1e6));
const capBudget = () => Number(process.env.GOOGLE_ADS_MAX_DAILY_BUDGET) || 50;
const capCpc = () => Number(process.env.GOOGLE_ADS_MAX_CPC) || 3;

const LIMITS = { headline: 30, description: 90, path: 15, sitelinkText: 25, sitelinkLine: 35, callout: 25, keyword: 80 };
const LANGUAGES = { en: 1000, de: 1001, fr: 1002, es: 1003, it: 1004, ja: 1005, ko: 1012, "zh-cn": 1017, "zh-tw": 1018, pt: 1014, vi: 1040 };
const DAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
const MINUTES = { 0: "ZERO", 15: "FIFTEEN", 30: "THIRTY", 45: "FORTY_FIVE" };
const MATCH = { exact: "EXACT", phrase: "PHRASE", broad: "BROAD" };

/** "(Monday[06:00-22:00]);(Tuesday[...])" (Google Ads Editor format) or [{day, start, end}] → AdSchedule criteria. */
function parseSchedule(v, problems) {
  const items = [];
  if (Array.isArray(v)) v.forEach((x) => items.push([str(x.day), str(x.start), str(x.end)]));
  else if (str(v)) {
    const re = /\(\s*([A-Za-z]+)\s*\[\s*(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})\s*\]\s*\)/g; let m;
    while ((m = re.exec(str(v)))) items.push([m[1], m[2], m[3]]);
    if (!items.length) problems.push(`adSchedule "${str(v)}" is not in the format (Monday[06:00-22:00]);(Tuesday[06:00-22:00])`);
  }
  return items.map(([day, start, end]) => {
    const d = day.toUpperCase();
    const [sh, sm] = start.split(":").map(Number), [eh, em] = end.split(":").map(Number);
    if (!DAYS.includes(d)) problems.push(`adSchedule day "${day}" is not a weekday name`);
    if (!(sm in MINUTES) || !(em in MINUTES)) problems.push(`adSchedule ${day}: minutes must be 00, 15, 30 or 45`);
    if (!(sh >= 0 && sh <= 23 && eh >= 0 && eh <= 24 && sh * 60 + sm < eh * 60 + em)) problems.push(`adSchedule ${day}: ${start}-${end} is not a valid time range`);
    return { dayOfWeek: d, startHour: sh, startMinute: MINUTES[sm], endHour: eh, endMinute: MINUTES[em] };
  });
}

function keywordOf(k, problems, where) {
  const [text, match] = Array.isArray(k) ? k : [k && k.text, k && (k.matchType || k.match_type)];
  const t = str(text), mt = MATCH[str(match || "phrase").toLowerCase()];
  if (!t) problems.push(`${where}: empty keyword`);
  else if (t.length > LIMITS.keyword || t.split(/\s+/).length > 10) problems.push(`${where}: keyword "${t}" is longer than 80 characters or 10 words`);
  if (!mt) problems.push(`${where}: keyword "${t}" match type "${match}" must be Exact, Phrase or Broad`);
  return { text: t, matchType: mt };
}

function checkLen(problems, label, text, max) {
  if (!str(text)) problems.push(`${label} is empty`);
  else if (str(text).length > max) problems.push(`${label} "${text}" is ${str(text).length} characters (max ${max})`);
}

function rsa(problems, where, headlines, descriptions, finalUrl, path1, path2) {
  const hs = headlines.map(str).filter(Boolean), ds = descriptions.map(str).filter(Boolean);
  if (hs.length < 3 || hs.length > 15) problems.push(`${where}: ${hs.length} headlines (need 3–15)`);
  if (ds.length < 2 || ds.length > 4) problems.push(`${where}: ${ds.length} descriptions (need 2–4)`);
  const dupes = hs.filter((h, i) => hs.findIndex((x) => x.toLowerCase() === h.toLowerCase()) !== i);
  if (dupes.length) problems.push(`${where}: duplicate headlines ${JSON.stringify(dupes)}`);
  hs.forEach((h) => { checkLen(problems, `${where} headline`, h, LIMITS.headline); if (h.includes("!")) problems.push(`${where}: "!" in headline "${h}"`); });
  ds.forEach((d) => checkLen(problems, `${where} description`, d, LIMITS.description));
  [path1, path2].forEach((p) => { if (str(p).length > LIMITS.path) problems.push(`${where}: path "${p}" is longer than ${LIMITS.path}`); });
  return {
    finalUrls: [finalUrl],
    responsiveSearchAd: { headlines: hs.map((text) => ({ text })), descriptions: ds.map((text) => ({ text })), ...(str(path1) ? { path1: str(path1) } : {}), ...(str(path2) ? { path2: str(path2) } : {}) },
  };
}

/** ads.plan.json (tripreviewall-google-ads skill) → one atomic list of googleAds:mutate operations. */
function buildCampaignOperations(cid, plan, opts = {}) {
  const problems = [];
  const c = plan.campaign || {};
  let tmp = 0; const next = (kind) => `customers/${cid}/${kind}/${--tmp}`;
  const ops = [];
  const name = str(opts.campaignName || c.name);
  const budget = Number(opts.dailyBudget != null ? opts.dailyBudget : c.budget);
  const finalUrl = str(c.finalUrl);
  if (!name) problems.push("campaign.name is missing");
  if (!(budget > 0)) problems.push("campaign.budget (daily budget) is missing");
  else if (budget > capBudget()) problems.push(`daily budget ${budget} is above the server cap ${capBudget()} (GOOGLE_ADS_MAX_DAILY_BUDGET)`);
  if (!/^https:\/\//.test(finalUrl)) problems.push("campaign.finalUrl must be a full https:// URL");

  const budgetRn = next("campaignBudgets");
  ops.push({ campaignBudgetOperation: { create: { resourceName: budgetRn, name: `${name} budget ${Date.now().toString(36)}`, amountMicros: micros(budget || 0), deliveryMethod: "STANDARD", explicitlyShared: false } } });

  const campRn = next("campaigns");
  const networks = str(c.networks).toLowerCase();
  ops.push({ campaignOperation: { create: {
    resourceName: campRn, name, status: "PAUSED", advertisingChannelType: "SEARCH", campaignBudget: budgetRn,
    manualCpc: { enhancedCpcEnabled: false },
    networkSettings: { targetGoogleSearch: true, targetSearchNetwork: /partner|search network/.test(networks), targetContentNetwork: false, targetPartnerSearchNetwork: false },
    geoTargetTypeSetting: {
      positiveGeoTargetType: /interest/i.test(str(c.targetingMethod)) ? "PRESENCE_OR_INTEREST" : "PRESENCE",
      negativeGeoTargetType: /interest/i.test(str(c.exclusionMethod)) ? "PRESENCE_OR_INTEREST" : "PRESENCE",
    },
    containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
  } } });
  if (c.bidStrategy && !/manual/i.test(str(c.bidStrategy))) problems.push(`bidStrategy "${c.bidStrategy}" is not supported here (Manual CPC only)`);

  const crit = (o) => ops.push({ campaignCriterionOperation: { create: { campaign: campRn, ...o } } });
  const langs = (Array.isArray(c.languages) ? c.languages : str(c.languages || "en").split(/[,;\s]+/)).map(str).filter(Boolean);
  for (const l of langs) {
    const id = /^\d+$/.test(l) ? l : LANGUAGES[l.toLowerCase()];
    if (!id) problems.push(`language "${l}" unknown (use a code like en or a language constant id)`); else crit({ language: { languageConstant: `languageConstants/${id}` } });
  }
  const locs = Array.isArray(c.locations) ? c.locations : [];
  if (!locs.length) problems.push("campaign.locations is empty (would target the whole world)");
  for (const loc of locs) {
    const id = digits(typeof loc === "object" ? loc.id : loc);
    if (!id) problems.push(`location ${JSON.stringify(loc)} has no numeric geo target id`); else crit({ location: { geoTargetConstant: `geoTargetConstants/${id}` } });
  }
  for (const s of parseSchedule(c.adSchedule, problems)) crit({ adSchedule: s });
  for (const k of plan.campaignNegatives || []) crit({ negative: true, keyword: keywordOf(k, problems, "campaign negative") });

  for (const [i, s] of (plan.sitelinks || []).entries()) {
    checkLen(problems, `sitelink ${i + 1} text`, s.text, LIMITS.sitelinkText);
    if (s.d1) checkLen(problems, `sitelink ${i + 1} line 1`, s.d1, LIMITS.sitelinkLine);
    if (s.d2) checkLen(problems, `sitelink ${i + 1} line 2`, s.d2, LIMITS.sitelinkLine);
    const rn = next("assets");
    ops.push({ assetOperation: { create: { resourceName: rn, finalUrls: [str(s.url) || finalUrl], sitelinkAsset: { linkText: str(s.text), ...(s.d1 ? { description1: str(s.d1) } : {}), ...(s.d2 ? { description2: str(s.d2) } : {}) } } } });
    ops.push({ campaignAssetOperation: { create: { campaign: campRn, asset: rn, fieldType: "SITELINK" } } });
  }
  for (const t of plan.callouts || []) {
    checkLen(problems, "callout", t, LIMITS.callout);
    const rn = next("assets");
    ops.push({ assetOperation: { create: { resourceName: rn, calloutAsset: { calloutText: str(t) } } } });
    ops.push({ campaignAssetOperation: { create: { campaign: campRn, asset: rn, fieldType: "CALLOUT" } } });
  }

  const groups = plan.adGroups || [];
  if (!groups.length) problems.push("adGroups is empty");
  const shared = plan.sharedHeadlines || [], descs = plan.descriptions || [];
  const cpcLimit = Math.min(capCpc(), Number(plan.economics && plan.economics.cpcCap) || Infinity);
  const summary = [];
  for (const g of groups) {
    const gName = str(g.name), cpc = Number(g.maxCpc);
    if (!gName) problems.push("an ad group has no name");
    if (!(cpc > 0)) problems.push(`ad group "${gName}": maxCpc missing`);
    else if (cpc > cpcLimit) problems.push(`ad group "${gName}": maxCpc ${cpc} is above the cap ${cpcLimit}`);
    const agRn = next("adGroups");
    ops.push({ adGroupOperation: { create: { resourceName: agRn, name: gName, campaign: campRn, status: "ENABLED", type: "SEARCH_STANDARD", cpcBidMicros: micros(cpc || 0) } } });
    const seen = new Set(); let kwCount = 0;
    for (const k of g.keywords || []) {
      const kw = keywordOf(k, problems, `ad group "${gName}"`);
      const key = `${kw.text.toLowerCase()}|${kw.matchType}`;
      if (seen.has(key)) { problems.push(`ad group "${gName}": duplicate keyword ${kw.text} (${kw.matchType})`); continue; }
      seen.add(key); kwCount++;
      ops.push({ adGroupCriterionOperation: { create: { adGroup: agRn, status: "ENABLED", keyword: kw } } });
    }
    if (!kwCount) problems.push(`ad group "${gName}" has no keywords`);
    for (const n of g.negatives || []) ops.push({ adGroupCriterionOperation: { create: { adGroup: agRn, negative: true, keyword: keywordOf(Array.isArray(n) ? n : [n, "Phrase"], problems, `ad group "${gName}" negative`) } } });
    ops.push({ adGroupAdOperation: { create: { adGroup: agRn, status: "ENABLED", ad: rsa(problems, `ad group "${gName}" main ad`, [...(g.headlines || []), ...shared], descs, finalUrl, c.path1, c.path2) } } });
    const b = plan.backupAd;
    if (b && Array.isArray(b.headlines) && b.headlines.length) {
      const terms = (plan.operatorTerms || []).map((t) => str(t).toLowerCase()).filter(Boolean);
      const allText = [...b.headlines, ...(b.descriptions || []), b.path1, b.path2].map((t) => str(t).toLowerCase()).join(" | ");
      const hit = terms.filter((t) => allText.includes(t));
      if (hit.length) problems.push(`backup ad uses operator terms ${JSON.stringify(hit)}`);
      ops.push({ adGroupAdOperation: { create: { adGroup: agRn, status: "PAUSED", ad: rsa(problems, `ad group "${gName}" backup ad`, b.headlines, b.descriptions || descs, finalUrl, b.path1, b.path2) } } });
    }
    summary.push({ adGroup: gName, maxCpc: cpc, keywords: kwCount, negatives: (g.negatives || []).length, ads: b ? "1 main (on) + 1 backup (paused)" : "1 main" });
  }
  return { ops, problems, campaignName: name, dailyBudget: budget, summary };
}

/** Raw operations from google_ads_mutate: creates and updates only, never ENABLED, never remove. */
function guardRawOperations(ops) {
  const problems = [];
  if (!Array.isArray(ops) || !ops.length) return ["operations must be a non-empty array of googleAds:mutate operations"];
  if (ops.length > 2000) problems.push("at most 2000 operations per call");
  ops.forEach((op, i) => {
    const keys = Object.keys(op || {});
    if (keys.length !== 1 || !/Operation$/.test(keys[0])) { problems.push(`operation ${i}: must have exactly one key like campaignOperation`); return; }
    const body = op[keys[0]] || {};
    if ("remove" in body) problems.push(`operation ${i}: remove is not allowed through this connector`);
    const obj = body.create || body.update;
    if (!obj) { problems.push(`operation ${i}: needs create or update`); return; }
    if (keys[0] === "campaignOperation" && body.create) {
      if (obj.status && obj.status !== "PAUSED") problems.push(`operation ${i}: new campaigns must be PAUSED`);
      obj.status = "PAUSED";
    }
    if (body.update && obj.status === "ENABLED") problems.push(`operation ${i}: turning things ON goes through google_ads_set_status with the owner's OK`);
    if (keys[0] === "campaignBudgetOperation" && obj.amountMicros && Number(obj.amountMicros) / 1e6 > capBudget()) problems.push(`operation ${i}: budget above the cap ${capBudget()}`);
    if (obj.cpcBidMicros && Number(obj.cpcBidMicros) / 1e6 > capCpc()) problems.push(`operation ${i}: CPC above the cap ${capCpc()}`);
  });
  return problems;
}

async function mutate(cid, ops, validateOnly, loginCustomerId) {
  return google.googleApi("ads", `${adsBase()}/customers/${cid}/googleAds:mutate`, {
    method: "POST", headers: adsHeaders(loginCustomerId), body: { mutateOperations: ops, validateOnly: !!validateOnly },
  });
}

function resultNames(out) {
  return (out.mutateOperationResponses || []).map((r) => { const v = Object.values(r)[0]; return v && v.resourceName; }).filter(Boolean);
}

const STATUS_LEVELS = {
  campaign: { op: "campaignOperation", rn: (cid, id) => `customers/${cid}/campaigns/${digits(id)}` },
  ad_group: { op: "adGroupOperation", rn: (cid, id) => `customers/${cid}/adGroups/${digits(id)}` },
  ad: { op: "adGroupAdOperation", rn: (cid, id) => `customers/${cid}/adGroupAds/${str(id).replace(/[^0-9~]/g, "")}` },
  keyword: { op: "adGroupCriterionOperation", rn: (cid, id) => `customers/${cid}/adGroupCriteria/${str(id).replace(/[^0-9~]/g, "")}` },
};

module.exports = function googleAdsWriteTools(ToolError, MCP_USER) {
  const wrap = (fn) => async (a) => {
    try { return await fn(a || {}); } catch (e) { if (e instanceof google.GoogleError) throw new ToolError(e.message); throw e; }
  };
  const audit = async (cid, summary) => { const { logAudit } = require("../auditLog"); await logAudit(MCP_USER, "create", "google_ads", cid, summary); };
  const parsePlan = (p) => {
    if (p && typeof p === "object") return p;
    try { return JSON.parse(str(p)); } catch (e) { throw new ToolError(`plan is not valid JSON: ${e.message}`); }
  };
  const writeNote = (validateOnly) => (validateOnly
    ? "DRY RUN (validate_only): Google checked every change and nothing was saved. Show the owner, then call again with validate_only: false to create it."
    : "Saved in Google Ads.");

  return [
    {
      name: "google_ads_create_search_campaign",
      title: "Google Ads: create Search campaign (paused)",
      description: "Create a complete Google Search campaign from an ads.plan.json (tripreviewall-google-ads skill format: campaign, adGroups, sharedHeadlines, descriptions, backupAd, campaignNegatives, sitelinks, callouts, operatorTerms, economics) in ONE atomic request: budget, campaign (always PAUSED, Manual CPC, Google search only, presence targeting), languages, locations, ad schedule, negatives, sitelink/callout assets, ad groups, keywords, a main RSA per ad group and a paused backup RSA. Defaults to validate_only: true (dry run, nothing saved). Refuses if a campaign with the same name already exists. Turning the campaign ON needs google_ads_set_status and the owner's OK.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: "object",
        properties: {
          customer_id: { type: "string", description: "Ads account id, e.g. 780-887-1217." },
          login_customer_id: { type: "string", description: "Manager (MCC) id the account is reached through, e.g. 465-101-8268." },
          plan: { type: ["object", "string"], description: "The ads.plan.json object (or its JSON text)." },
          campaign_name: { type: "string", description: "Optional: overrides plan.campaign.name (e.g. add TEST)." },
          daily_budget: { type: "number", description: "Optional: overrides plan.campaign.budget (account currency)." },
          validate_only: { type: "boolean", default: true, description: "true = dry run, nothing saved. false = create it (paused)." },
        },
        required: ["customer_id", "plan"],
      },
      run: wrap(async (a) => {
        const cid = customerId(a.customer_id);
        const validateOnly = a.validate_only !== false;
        const built = buildCampaignOperations(cid, parsePlan(a.plan), { campaignName: a.campaign_name, dailyBudget: a.daily_budget });
        if (built.problems.length) throw new ToolError(`Nothing was sent to Google. Fix these in the plan:\n- ${built.problems.join("\n- ")}`);
        const same = await adsSearch(cid, `SELECT campaign.id, campaign.status FROM campaign WHERE campaign.name = '${built.campaignName.replace(/['\\]/g, "")}' AND campaign.status != 'REMOVED' LIMIT 5`, a.login_customer_id);
        if (same.length) throw new ToolError(`A campaign named "${built.campaignName}" already exists (id ${same[0].campaign.id}, ${same[0].campaign.status}). Nothing was created. Use another campaign_name.`);
        const out = await mutate(cid, built.ops, validateOnly, a.login_customer_id);
        const names = resultNames(out);
        const campaignRn = names.find((n) => /\/campaigns\/\d+$/.test(n)) || null;
        const campaignIdNew = campaignRn ? campaignRn.split("/").pop() : null;
        if (!validateOnly) await audit(cid, `Claude (MCP) created PAUSED Google Ads campaign "${built.campaignName}" (id ${campaignIdNew}, ${built.summary.length} ad groups, $${built.dailyBudget}/day) in account ${cid}`);
        return {
          validateOnly, note: writeNote(validateOnly), customerId: cid, campaign: built.campaignName, campaignId: campaignIdNew, status: "PAUSED",
          dailyBudget: built.dailyBudget, operations: built.ops.length, adGroups: built.summary,
          ...(campaignIdNew ? { openInGoogleAds: `https://ads.google.com/aw/campaigns?campaignId=${campaignIdNew}&__c=${cid}` } : {}),
        };
      }),
    },
    {
      name: "google_ads_set_status",
      title: "Google Ads: pause or enable",
      description: "Set the status of campaigns, ad groups, ads or keywords to PAUSED or ENABLED. ENABLED starts spending money: only with the owner's explicit OK in this conversation, passed as owner_approved: true. Ids: campaign / ad_group = numeric id; ad = 'adGroupId~adId'; keyword = 'adGroupId~criterionId' (from google_ads_query). Defaults to validate_only: true.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        type: "object",
        properties: {
          customer_id: { type: "string" },
          login_customer_id: { type: "string" },
          level: { type: "string", enum: Object.keys(STATUS_LEVELS) },
          ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 200 },
          status: { type: "string", enum: ["PAUSED", "ENABLED"] },
          owner_approved: { type: "boolean", default: false, description: "Required true for ENABLED: the owner said yes to turning it on." },
          validate_only: { type: "boolean", default: true },
        },
        required: ["customer_id", "level", "ids", "status"],
      },
      run: wrap(async (a) => {
        const cid = customerId(a.customer_id);
        const lvl = STATUS_LEVELS[a.level];
        if (!lvl) throw new ToolError("level must be campaign, ad_group, ad or keyword.");
        if (!["PAUSED", "ENABLED"].includes(a.status)) throw new ToolError("status must be PAUSED or ENABLED.");
        if (a.status === "ENABLED" && a.owner_approved !== true) throw new ToolError("Turning ads ON spends money. Ask the owner first, then call again with owner_approved: true. Nothing was changed.");
        const ids = (Array.isArray(a.ids) ? a.ids : []).map(str).filter(Boolean);
        if (!ids.length) throw new ToolError("ids is empty.");
        const validateOnly = a.validate_only !== false;
        const ops = ids.map((id) => ({ [lvl.op]: { update: { resourceName: lvl.rn(cid, id), status: a.status }, updateMask: "status" } }));
        const out = await mutate(cid, ops, validateOnly, a.login_customer_id);
        if (!validateOnly) {
          const { logAudit } = require("../auditLog");
          await logAudit(MCP_USER, "update", "google_ads", cid, `Claude (MCP) set ${ids.length} Google Ads ${a.level}(s) to ${a.status} in account ${cid}: ${ids.join(", ")}`);
        }
        return { validateOnly, note: writeNote(validateOnly), level: a.level, status: a.status, changed: validateOnly ? [] : resultNames(out) };
      }),
    },
    {
      name: "google_ads_set_campaign_budget",
      title: "Google Ads: change daily budget",
      description: "Change a campaign's daily budget (account currency), capped by GOOGLE_ADS_MAX_DAILY_BUDGET on the server. Defaults to validate_only: true.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        type: "object",
        properties: {
          customer_id: { type: "string" }, login_customer_id: { type: "string" },
          campaign_id: { type: "string" }, daily_budget: { type: "number" },
          validate_only: { type: "boolean", default: true },
        },
        required: ["customer_id", "campaign_id", "daily_budget"],
      },
      run: wrap(async (a) => {
        const cid = customerId(a.customer_id);
        const amount = Number(a.daily_budget);
        if (!(amount > 0)) throw new ToolError("daily_budget must be a positive number.");
        if (amount > capBudget()) throw new ToolError(`daily_budget ${amount} is above the server cap ${capBudget()} (GOOGLE_ADS_MAX_DAILY_BUDGET). Nothing was changed.`);
        const rows = await adsSearch(cid, `SELECT campaign.name, campaign.campaign_budget, campaign_budget.amount_micros, campaign_budget.explicitly_shared FROM campaign WHERE campaign.id = ${digits(a.campaign_id)} LIMIT 1`, a.login_customer_id);
        if (!rows.length) throw new ToolError(`No campaign ${a.campaign_id} in account ${cid}.`);
        const r = rows[0];
        if (r.campaignBudget && r.campaignBudget.explicitlyShared) throw new ToolError("That campaign uses a shared budget; change it in Google Ads. Nothing was changed.");
        const validateOnly = a.validate_only !== false;
        await mutate(cid, [{ campaignBudgetOperation: { update: { resourceName: r.campaign.campaignBudget, amountMicros: micros(amount) }, updateMask: "amountMicros" } }], validateOnly, a.login_customer_id);
        const before = r.campaignBudget ? Number(r.campaignBudget.amountMicros) / 1e6 : null;
        if (!validateOnly) {
          const { logAudit } = require("../auditLog");
          await logAudit(MCP_USER, "update", "google_ads", cid, `Claude (MCP) changed budget of campaign "${r.campaign.name}" from ${before} to ${amount}/day in account ${cid}`);
        }
        return { validateOnly, note: writeNote(validateOnly), campaign: r.campaign.name, before, after: amount };
      }),
    },
    {
      name: "google_ads_mutate",
      title: "Google Ads: raw create/update",
      description: "Escape hatch for fixes the other tools do not cover: send raw googleAds:mutate operations (REST JSON, camelCase, e.g. [{adGroupCriterionOperation:{create:{adGroup:'customers/1/adGroups/2', status:'ENABLED', keyword:{text:'x', matchType:'PHRASE'}}}}]). Temporary negative ids work for linking new objects. Allowed: create and update. Refused: remove, setting anything to ENABLED by update (use google_ads_set_status), campaigns not PAUSED, budgets/CPC above the server caps. Defaults to validate_only: true.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: "object",
        properties: {
          customer_id: { type: "string" }, login_customer_id: { type: "string" },
          operations: { type: "array", items: { type: "object" } },
          summary: { type: "string", description: "One line for the Audit Log: what this changes and why." },
          validate_only: { type: "boolean", default: true },
        },
        required: ["customer_id", "operations", "summary"],
      },
      run: wrap(async (a) => {
        const cid = customerId(a.customer_id);
        const ops = Array.isArray(a.operations) ? a.operations : [];
        const problems = guardRawOperations(ops);
        if (problems.length) throw new ToolError(`Nothing was sent to Google:\n- ${problems.join("\n- ")}`);
        const validateOnly = a.validate_only !== false;
        const out = await mutate(cid, ops, validateOnly, a.login_customer_id);
        if (!validateOnly) await audit(cid, `Claude (MCP) Google Ads change in account ${cid} (${ops.length} operations): ${str(a.summary).slice(0, 300)}`);
        return { validateOnly, note: writeNote(validateOnly), operations: ops.length, results: validateOnly ? [] : resultNames(out) };
      }),
    },
  ];
};

module.exports.buildCampaignOperations = buildCampaignOperations;
module.exports.guardRawOperations = guardRawOperations;
module.exports.parseSchedule = parseSchedule;
