/**
 * Minimal read-only Google API client for the MCP endpoint: Search Console
 * and Google Analytics 4 (Data API), authenticated as a service account.
 * No extra npm packages: the JWT is signed with Node's crypto and the calls
 * use the built-in fetch (Node 18+).
 *
 *   GOOGLE_SA_KEY_FILE  absolute path of the service-account JSON key
 *   GSC_SITE_URL        Search Console property, default sc-domain:tripreviewall.com
 *   GA4_PROPERTY_ID     numeric GA4 property id
 */
const fs = require("fs");
const crypto = require("crypto");

const SCOPES = {
  gsc: "https://www.googleapis.com/auth/webmasters.readonly",
  ga4: "https://www.googleapis.com/auth/analytics.readonly",
};
const TOKEN_URL = "https://oauth2.googleapis.com/token";

class GoogleError extends Error {}

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

let keyCache = null; // { file, mtimeMs, key }
function loadKey() {
  const file = (process.env.GOOGLE_SA_KEY_FILE || "").trim();
  if (!file) throw new GoogleError("Google is not set up on the server yet: GOOGLE_SA_KEY_FILE is empty in admin/.env.");
  let stat;
  try { stat = fs.statSync(file); } catch { throw new GoogleError(`The Google key file ${file} (GOOGLE_SA_KEY_FILE) was not found on the server.`); }
  if (keyCache && keyCache.file === file && keyCache.mtimeMs === stat.mtimeMs) return keyCache.key;
  let key;
  try { key = JSON.parse(fs.readFileSync(file, "utf8")); } catch { throw new GoogleError(`The Google key file ${file} is not valid JSON.`); }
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

/** Call a Google API with the service account. which: "gsc" | "ga4". */
async function googleApi(which, url, { method = "GET", body } = {}) {
  const token = await accessToken(SCOPES[which]);
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (res.ok) return out;
  const msg = (out.error && out.error.message) || res.statusText;
  if (res.status === 403 || res.status === 404) {
    const who = serviceAccountEmail();
    const where = which === "gsc"
      ? `Search Console (Settings → Users and permissions) for ${gscSite()}`
      : `GA4 property ${process.env.GA4_PROPERTY_ID || "?"} (Admin → Property access management, role Viewer)`;
    const api = which === "gsc" ? "Google Search Console API" : "Google Analytics Data API";
    throw new GoogleError(`Google refused (${res.status}): ${msg}\nCheck that ${who || "the service account"} is added in ${where}, and that the ${api} is enabled in the Google Cloud project.`);
  }
  throw new GoogleError(`Google API error (${res.status}): ${msg}`);
}

function gscSite() { return (process.env.GSC_SITE_URL || "sc-domain:tripreviewall.com").trim(); }
function ga4Property() {
  const id = String(process.env.GA4_PROPERTY_ID || "").trim().replace(/^properties\//, "");
  if (!/^\d+$/.test(id)) throw new GoogleError("GA4_PROPERTY_ID is not set in admin/.env (a number from GA4 → Admin → Property details).");
  return id;
}

function _resetForTests() { keyCache = null; tokens.clear(); }

module.exports = { googleApi, gscSite, ga4Property, serviceAccountEmail, signJwt, GoogleError, SCOPES, _resetForTests };
