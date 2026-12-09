/**
 * Minimal read-only Google API client for the MCP endpoint: Search Console
 * and Google Analytics 4 (Data API). Two ways to sign in (no extra npm packages,
 * built-in fetch, Node 18+):
 *
 *   GOOGLE_OAUTH_TOKEN_FILE  the owner's own Google login: JSON with client_id,
 *                            client_secret, refresh_token, written once by
 *                            `npm run google-login` (preferred when set)
 *   GOOGLE_SA_KEY_FILE       or a service-account JSON key (JWT signed with crypto)
 *
 *   GSC_SITE_URL        Search Console property, default sc-domain:tripreviewall.com
 *   GA4_PROPERTY_ID     numeric GA4 property id
 */
const fs = require("fs");
const crypto = require("crypto");

const SCOPES = {
  gsc: "https://www.googleapis.com/auth/webmasters.readonly",
  ga4: "https://www.googleapis.com/auth/analytics.readonly",
  ads: "https://www.googleapis.com/auth/adwords",
};
const TOKEN_URL = "https://oauth2.googleapis.com/token";

class GoogleError extends Error {}

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

const oauthFile = () => (process.env.GOOGLE_OAUTH_TOKEN_FILE || "").trim();

function readJsonFile(file, envName) {
  let stat;
  try { stat = fs.statSync(file); } catch { throw new GoogleError(`The Google file ${file} (${envName}) was not found on the server.`); }
  try { return { stat, json: JSON.parse(fs.readFileSync(file, "utf8")) }; } catch { throw new GoogleError(`The Google file ${file} (${envName}) is not valid JSON.`); }
}

let keyCache = null; // { file, mtimeMs, key }
function loadKey() {
  const file = (process.env.GOOGLE_SA_KEY_FILE || "").trim();
  if (!file) throw new GoogleError("Google is not set up on the server yet: set GOOGLE_OAUTH_TOKEN_FILE (run npm run google-login) or GOOGLE_SA_KEY_FILE in admin/.env.");
  const { stat, json: key } = readJsonFile(file, "GOOGLE_SA_KEY_FILE");
  if (keyCache && keyCache.file === file && keyCache.mtimeMs === stat.mtimeMs) return keyCache.key;
  if (!key.client_email || !key.private_key) throw new GoogleError("The Google key file has no client_email/private_key: download a JSON key of a service account.");
  keyCache = { file, mtimeMs: stat.mtimeMs, key };
  return key;
}

function serviceAccountEmail() {
  try { return loadKey().client_email; } catch { return null; }
}

function signJwt(key, scope, now = Math.floor(Date.now() / 1000)) {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: key.client_email, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 }));
  const sig = crypto.createSign("RSA-SHA256").update(`${header}.${claims}`).sign(key.private_key);
  return `${header}.${claims}.${b64url(sig)}`;
}

const tokens = new Map(); // scope -> { token, exp }
async function accessToken(scope) {
  if (oauthFile()) return oauthAccessToken();
  const key = loadKey();
  const cached = tokens.get(`${key.client_email} ${scope}`);
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signJwt(key, scope) }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    throw new GoogleError(`Google sign-in failed (${res.status}): ${body.error_description || body.error || "no access token"}. Check that the key in GOOGLE_SA_KEY_FILE has not been deleted in Google Cloud.`);
  }
  tokens.set(`${key.client_email} ${scope}`, { token: body.access_token, exp: Date.now() + (Number(body.expires_in) || 3600) * 1000 });
  return body.access_token;
}

/** Access token from the owner's stored refresh token (covers both scopes). */
async function oauthAccessToken() {
  const file = oauthFile();
  const { json: t } = readJsonFile(file, "GOOGLE_OAUTH_TOKEN_FILE");
  if (!t.client_id || !t.client_secret || !t.refresh_token) throw new GoogleError(`${file} has no client_id/client_secret/refresh_token: run npm run google-login again.`);
  const cached = tokens.get(`oauth ${t.refresh_token}`);
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: t.client_id, client_secret: t.client_secret, refresh_token: t.refresh_token }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    const hint = body.error === "invalid_grant"
      ? " The Google login expired or was revoked (an OAuth app left in Testing expires after 7 days: set it to In production). Run npm run google-login again."
      : "";
    throw new GoogleError(`Google sign-in failed (${res.status}): ${body.error_description || body.error || "no access token"}.${hint}`);
  }
  tokens.set(`oauth ${t.refresh_token}`, { token: body.access_token, exp: Date.now() + (Number(body.expires_in) || 3600) * 1000 });
  return body.access_token;
}

/** Call a Google API. which: "gsc" | "ga4" | "ads". */
async function googleApi(which, url, { method = "GET", body, headers = {} } = {}) {
  const token = await accessToken(SCOPES[which]);
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (res.ok) return out;
  const msg = (out.error && out.error.message) || res.statusText;
  if (which === "ads") throw new GoogleError(adsErrorText(res.status, out, msg));
  if (res.status === 403 || res.status === 404) {
    const who = oauthFile() ? "the Google account used in npm run google-login" : serviceAccountEmail();
    const where = which === "gsc"
      ? `Search Console (Settings → Users and permissions) for ${gscSite()}`
      : `GA4 property ${process.env.GA4_PROPERTY_ID || "?"} (Admin → Property access management, role Viewer)`;
    const api = which === "gsc" ? "Google Search Console API" : "Google Analytics Data API";
    throw new GoogleError(`Google refused (${res.status}): ${msg}\nCheck that ${who || "the service account"} has access in ${where}, and that the ${api} is enabled in the Google Cloud project.`);
  }
  throw new GoogleError(`Google API error (${res.status}): ${msg}`);
}

function adsErrorText(status, out, msg) {
  const details = JSON.stringify((out.error && out.error.details) || []);
  const codes = [...new Set((details.match(/"([A-Z][A-Z_]{5,})"/g) || []).map((c) => c.replace(/"/g, "")))].filter((c) => !/^(INVALID_ARGUMENT|PERMISSION_DENIED|UNAUTHENTICATED)$/.test(c));
  const who = oauthFile() ? "the Google account used in npm run google-login" : (serviceAccountEmail() || "the service account");
  let hint = "";
  if (/NOT_APPROVED_FOR_PRODUCTION|DEVELOPER_TOKEN_NOT_APPROVED|ACTION_NOT_PERMITTED/.test(details)) hint = "The Google Cloud project only has test access to the Google Ads API. In Google Cloud → APIs & Services → Google Ads API, apply for Explorer or Basic access.";
  else if (/NOT_ADS_USER|USER_PERMISSION_DENIED|CUSTOMER_NOT_ENABLED/.test(details) || status === 403) hint = `Check that ${who} is added as a user in that Google Ads account (Admin → Access and security), and that the Google Ads API is enabled in the Google Cloud project. For an account reached through a manager (MCC), pass login_customer_id.`;
  return `Google Ads error (${status}): ${msg}${codes.length ? ` [${codes.join(", ")}]` : ""}${hint ? `\n${hint}` : ""}`;
}

function gscSite() { return (process.env.GSC_SITE_URL || "sc-domain:tripreviewall.com").trim(); }
function ga4Property() {
  const id = String(process.env.GA4_PROPERTY_ID || "").trim().replace(/^properties\//, "");
  if (!/^\d+$/.test(id)) throw new GoogleError("GA4_PROPERTY_ID is not set in admin/.env (a number from GA4 → Admin → Property details).");
  return id;
}

function _resetForTests() { keyCache = null; tokens.clear(); }

module.exports = { TOKEN_URL, googleApi, gscSite, ga4Property, serviceAccountEmail, signJwt, GoogleError, SCOPES, _resetForTests };
