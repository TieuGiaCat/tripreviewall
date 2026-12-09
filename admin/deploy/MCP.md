# Claude connector (MCP endpoint)

`POST https://tripreviewall.com/mcp` lets Claude (claude.ai, Claude Desktop,
Claude Code) work with the admin data through the Model Context Protocol
(Streamable HTTP, stateless JSON). Code: `admin/src/routes/mcpRoute.js`.

## Tools

| Tool | What it does |
| - | - |
| `list_tours`, `get_tour` | Read tours (any status), full content, ratings, affiliate links |
| `list_posts`, `get_post` | Read blog articles |
| `affiliate_click_stats` | Affiliate clicks by tour / article / platform / day |
| `list_leads` | Contact and transportation enquiries |
| `recent_admin_activity` | Audit Log |
| `check_tour_json` | Dry run of Admin → Tours → Import JSON (writes nothing) |
| `import_tour_json` | Create/update a tour from JSON; `publish: true` puts it live |
| `create_post`, `update_post` | Write blog articles; `publish: true` puts a new one live; live posts are rebuilt on update |
| `set_tour_status`, `set_post_status` | Publish or switch back to Draft |
| `search_console_performance` | GSC clicks / impressions / CTR / position by query, page, country, device, date |
| `search_console_inspect_url`, `search_console_sitemaps` | GSC index status of a URL; submitted sitemaps |
| `analytics_report`, `analytics_realtime` | GA4 reports (any dimensions/metrics); last 30 minutes |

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

## Google Search Console + GA4 (read only)

Code: `admin/src/lib/googleApis.js`, `admin/src/routes/mcpGoogleTools.js`. Uses a
Google Cloud service account (no npm packages added).

1. Google Cloud: create a project, enable **Google Search Console API** and
   **Google Analytics Data API**, create a service account, add a JSON key.
2. Search Console → Settings → Users and permissions → add the service-account
   email as **Restricted**. GA4 → Admin → Property access management → add it as **Viewer**.
3. Copy the key to the VPS outside the repo: `/home/deploy/secrets/google-sa.json`, `chmod 600`.
4. `.env`: `GOOGLE_SA_KEY_FILE=/home/deploy/secrets/google-sa.json`,
   `GSC_SITE_URL=sc-domain:tripreviewall.com` (or `https://tripreviewall.com/` for a URL-prefix property),
   `GA4_PROPERTY_ID=<number>`; then `pm2 restart tripreviewall-admin --update-env`.
5. In Claude, reconnect/refresh the connector so it sees the new tools.

Errors name what is missing (key file, property id, or which account needs access).
