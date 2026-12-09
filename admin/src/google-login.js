/**
 * One-time Google login for the MCP Search Console / GA4 tools.
 *
 *   npm run google-login -- /home/deploy/secrets/client_secret.json
 *
 * Reads the OAuth client (type "Desktop app") downloaded from Google Cloud,
 * prints a link to open in any browser, then asks for the address the browser
 * ends up on (http://localhost/?code=... — the page itself will not load, that
 * is expected). Saves client_id, client_secret and refresh_token to
 * GOOGLE_OAUTH_TOKEN_FILE (default /home/deploy/secrets/google-oauth.json), chmod 600.
 */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { SCOPES, TOKEN_URL } = require("./lib/googleApis");

const REDIRECT = "http://localhost";

function readClient(file) {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const c = raw.installed || raw.web || raw;
  if (!c.client_id || !c.client_secret) throw new Error("This file has no client_id/client_secret. Download the OAuth client JSON (type Desktop app) from Google Cloud → Credentials.");
  return c;
}

/** Accepts the whole http://localhost/?code=...&scope=... address, or just the code. */
function codeFrom(input) {
  const s = String(input || "").trim();
  if (/^https?:\/\//.test(s)) {
    const u = new URL(s);
    if (u.searchParams.get("error")) throw new Error(`Google said: ${u.searchParams.get("error")}`);
    return u.searchParams.get("code") || "";
  }
  return decodeURIComponent(s);
}

async function main() {
  const clientFile = process.argv[2];
  if (!clientFile) throw new Error("Usage: npm run google-login -- /path/to/client_secret.json");
  const client = readClient(clientFile);
  const out = (process.env.GOOGLE_OAUTH_TOKEN_FILE || "/home/deploy/secrets/google-oauth.json").trim();

  const url = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: client.client_id, redirect_uri: REDIRECT, response_type: "code",
    scope: `${SCOPES.gsc} ${SCOPES.ga4} ${SCOPES.ads}`, access_type: "offline", prompt: "consent",
  });
  console.log("\n1) Open this link in your browser and sign in with the Google account that owns Search Console:\n");
  console.log(url);
  console.log("\n2) After you click Allow, the browser shows an error page (localhost). That is expected.");
  console.log("   Copy the WHOLE address from the browser's address bar and paste it here.\n");

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((r) => rl.question("Address: ", r));
  rl.close();
  const code = codeFrom(answer);
  if (!code) throw new Error("No code found in what you pasted. Copy the whole address that starts with http://localhost/?");

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client.client_id, client_secret: client.client_secret, redirect_uri: REDIRECT }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.refresh_token) throw new Error(`Google did not return a refresh token (${res.status}): ${body.error_description || body.error || "unknown"}. Run the command again and use the new link.`);

  fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
  fs.writeFileSync(out, JSON.stringify({ client_id: client.client_id, client_secret: client.client_secret, refresh_token: body.refresh_token }, null, 2), { mode: 0o600 });
  fs.chmodSync(out, 0o600);
  console.log(`\nOK. Saved to ${out}`);
  console.log(`Now make sure admin/.env has:  GOOGLE_OAUTH_TOKEN_FILE=${out}`);
  console.log("then run:  pm2 restart tripreviewall-admin --update-env");
}

if (require.main === module) main().catch((e) => { console.error(`\nERROR: ${e.message}`); process.exit(1); });
module.exports = { codeFrom, readClient };
