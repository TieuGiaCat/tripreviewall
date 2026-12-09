# Claude connector (MCP endpoint)

`POST https://tripreviewall.com/mcp` lets Claude (claude.ai, Claude Desktop,
Claude Code) work with the admin data through the Model Context Protocol
(Streamable HTTP, stateless JSON). Code: `admin/src/routes/mcpRoute.js`.

## Tools

| Tool | What it does |
| - | - |
| `list_tours`, `get_tour` | Read tours (any status), full content, ratings, affiliate links |
| `list_posts`, `get_post` | Read blog articles |
| `affiliate_click_stats` | Real affiliate clicks (bots, bursts, repeats left out) by tour / article / platform / day / source (tour page, article, landing page); `group_by: flag` shows what was filtered |
| `list_leads` | Contact and transportation enquiries |
| `recent_admin_activity` | Audit Log |
| `check_tour_json` | Dry run of Admin → Tours → Import JSON (writes nothing) |
| `import_tour_json` | Create/update a tour from JSON; `publish: true` puts it live |
| `create_post`, `update_post` | Write blog articles; `publish: true` puts a new one live; live posts are rebuilt on update |
| `set_tour_status`, `set_post_status` | Publish or switch back to Draft |
| `add_image_from_url` | Download an image (https URL) as WebP into /uploads/media/, then add it to a tour gallery, set a post's featured image, or just return its site URL; live pages are rebuilt |
| `search_console_performance` | GSC clicks / impressions / CTR / position by query, page, country, device, date |
| `search_console_inspect_url`, `search_console_sitemaps` | GSC index status of a URL; submitted sitemaps |
| `analytics_report`, `analytics_realtime` | GA4 reports (any dimensions/metrics); last 30 minutes |
| `google_ads_list_accounts`, `google_ads_performance`, `google_ads_query` | Google Ads accounts; results by campaign / ad group / keyword / search term / ad / day; any read-only GAQL |

Nothing can be deleted, and users/settings are out of reach. Every write is in
the Audit Log as `claude-mcp`. Each tool can also be set to "Needs approval"
or "Blocked" in Claude's connector settings.

## Setup

1. `.env`: `MCP_TOKEN=<64 random hex chars>` (empty = endpoint off, 404).
   Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
2. `pm2 restart tripreviewall-admin`
3. Nginx: include `deploy/nginx/tripreviewall-mcp.conf` in the 443 server block, `nginx -t`, reload.
4. Check: `curl -s -X POST https://tripreviewall.com/mcp -H "Authorization: Bearer <token>" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'`
   → `{"jsonrpc":"2.0","id":1,"result":{}}`
5. claude.ai → Customize → Connectors → Add custom connector. URL `https://tripreviewall.com/mcp`.
   Authentication: API key / request header `Authorization` with value `Bearer <token>`.

Rotate the token by changing `MCP_TOKEN`, restarting PM2 and updating the connector.

## Google Search Console + GA4 + Google Ads (read only)

Code: `admin/src/lib/googleApis.js`, `admin/src/routes/mcpGoogleTools.js`,
`admin/src/google-login.js`. No npm packages added.

### Option A (recommended): the owner's own Google login (OAuth)

1. Google Cloud: enable **Google Search Console API** (and **Google Analytics Data API**).
2. Google Auth Platform → Branding/Audience: app name, External, then **Publish app**
   (In production). An app left in *Testing* loses its login after 7 days.
3. Clients → Create client → **Desktop app** → download the JSON.
4. Copy it to `/home/deploy/secrets/client_secret.json` on the VPS, then
   `cd ~/tripreviewall/admin && npm run google-login -- /home/deploy/secrets/client_secret.json`.
   Open the printed link, sign in, Allow (click Advanced → Go to … on the "unverified app"
   screen), copy the `http://localhost/?code=…` address back into the terminal.
5. `.env`: `GOOGLE_OAUTH_TOKEN_FILE=/home/deploy/secrets/google-oauth.json`,
   `GSC_SITE_URL=sc-domain:tripreviewall.com` (or `https://tripreviewall.com/`),
   `GA4_PROPERTY_ID=<number>` (optional), then `pm2 restart tripreviewall-admin --update-env`.

### Option B: service account

Set `GOOGLE_SA_KEY_FILE` to a service-account JSON key and add its email in
Search Console (Restricted) and GA4 (Viewer). Option A wins when both are set.

Google Ads: enable **Google Ads API** in the same Cloud project and apply for
**Explorer** or **Basic** access on its overview page (a test-only project gets
`CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION`). Developer tokens are no longer needed
(optional `GOOGLE_ADS_DEVELOPER_TOKEN` is still sent if set). Add the service account
in each Ads account (Admin → Access and security); for accounts reached through a
manager set `GOOGLE_ADS_LOGIN_CUSTOMER_ID`. After adding Ads, an OAuth login must be
run again (`npm run google-login`) to grant the Ads scope.

Errors name what is missing. Reconnect the connector in Claude to see new tools.
