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
