const { esc } = require("./utils");
const ADMIN_CSS_V = Date.now().toString(36); // changes on every pm2 restart → fresh admin.css after deploys

const ADMIN_FONTS = "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Inter:wght@400;500;600&display=swap";

/* Lucide outline icons (lucide.dev, ISC), 16px, stroke 1.5 — one set for the whole admin. */
const ICON_PATHS = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  tours: '<path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15"/><path d="M9 3.236v15"/>',
  blog: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  destinations: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
  operators: '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/>',
  authors: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
  media: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  leads: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  analytics: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="m19 9-5 5-4-4-3 3"/>',
  "page-seo": '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  "audit-log": '<path d="M12 6v6l4 2"/><circle cx="12" cy="12" r="10"/>',
};
function icon(name) {
  return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ""}</svg>`;
}

// Grouped by what the person is doing: writing the site, watching how it does, running the admin.
const NAV_GROUPS = [
  { label: null, items: [
    { key: "dashboard", label: "Dashboard", href: "/admin/dashboard" },
  ] },
  { label: "Content", items: [
    { key: "tours", label: "Tours", href: "/admin/tours" },
    { key: "operators", label: "Operators", href: "/admin/operators" },
    { key: "blog", label: "Blog posts", href: "/admin/posts" },
    { key: "destinations", label: "Destinations", href: "/admin/destinations" },
    { key: "authors", label: "Authors", href: "/admin/authors" },
    { key: "media", label: "Media library", href: "/admin/media" },
  ] },
  { label: "Audience", items: [
    { key: "leads", label: "Leads", href: "/admin/leads" },
    { key: "analytics", label: "Analytics", href: "/admin/analytics" },
    { key: "page-seo", label: "Page SEO", href: "/admin/page-seo" },
  ] },
  { label: "Admin", items: [
    { key: "users", label: "Users", href: "/admin/users" },
    { key: "settings", label: "Settings", href: "/admin/settings/email" },
    { key: "audit-log", label: "Audit log", href: "/admin/audit-log" },
  ] },
];

function adminHead(title) {
  return `<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<link rel="mask-icon" href="/safari-pinned-tab.svg" color="#0B3B4F">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="#0B3B4F">
<title>${esc(title)} — Tripreviewall Admin</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${ADMIN_FONTS}">
<link rel="stylesheet" href="/admin/public/admin.css?v=${ADMIN_CSS_V}">`;
}

function layout({ title, activeNav, user, body, extraHead, extraScripts }) {
  const nav = NAV_GROUPS.map((g) => `
      <div class="nav-group">
        ${g.label ? `<div class="nav-group-label">${esc(g.label)}</div>` : ""}
        ${g.items.map((item) => `<a href="${item.href}"${item.key === activeNav ? ' class="active" aria-current="page"' : ""}>${icon(item.key)}<span>${esc(item.label)}</span></a>`).join("")}
      </div>`).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
${adminHead(title)}
${extraHead || ""}
</head>
<body>
<div class="app-shell">
  <aside class="sidebar">
    <a class="sidebar-logo" href="/admin/dashboard"><span class="a">Tripreview</span><span class="b">all</span><span class="sidebar-logo-tag">Admin</span></a>
    <nav class="sidebar-nav" aria-label="Admin">${nav}</nav>
    <div class="sidebar-user">
      <div class="sidebar-user-name">${esc(user.name || user.email)}</div>
      <div class="sidebar-user-role">${esc(user.role)}</div>
      <form method="POST" action="/admin/logout" class="sidebar-logout"><button type="submit">Log out</button></form>
    </div>
  </aside>
  <main class="main-content">
    ${body}
  </main>
</div>
${extraScripts || ""}
<script>
  // Shared by every Tour/Post/Author/Destination edit form's "Browse Existing
  // Images" button — opens the Media Library in picker mode, waits for the
  // chosen image via postMessage, applies it server-side, then reloads.
  function openMediaPicker(targetType, targetId) {
    window.open("/admin/media?pick=1", "mediaPicker", "width=900,height=700");
    window.addEventListener("message", function handler(e) {
      if (!e.data || e.data.type !== "media-picked") return;
      window.removeEventListener("message", handler);
      fetch("/admin/media/apply", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ targetType: targetType, targetId: targetId, url: e.data.url }),
      })
        .then(function (r) { return r.json(); })
        .then(function (res) {
          if (res.ok) location.reload();
          else alert("Could not apply the image: " + (res.error || "unknown error"));
        })
        .catch(function () { alert("Could not apply the image — network error."); });
    });
  }
</script>
</body>
</html>`;
}

function loginPage({ error } = {}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
${adminHead("Log in")}
</head>
<body>
<div class="login-wrap">
  <div class="login-card">
    <div class="login-logo"><span class="a">Tripreview</span><span class="b">all</span><span class="sidebar-logo-tag">Admin</span></div>
    ${error ? `<div class="alert alert-error">${esc(error)}</div>` : ""}
    <form method="POST" action="/admin/login">
      <div class="form-field" style="margin-bottom:16px;">
        <label for="email">Email</label>
        <input type="email" id="email" name="email" required autofocus>
      </div>
      <div class="form-field" style="margin-bottom:24px;">
        <label for="password">Password</label>
        <input type="password" id="password" name="password" required>
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%;justify-content:center;">Log in</button>
    </form>
  </div>
</div>
</body>
</html>`;
}

function paginationHtml(currentPage, totalPages, baseUrl, otherParams = {}) {
  if (totalPages <= 1) return "";
  const linkFor = (p) => {
    const params = new URLSearchParams(otherParams);
    params.set("page", p);
    return `${baseUrl}?${params.toString()}`;
  };
  const parts = [];
  if (currentPage > 1) parts.push(`<a href="${esc(linkFor(currentPage - 1))}" class="btn btn-secondary btn-sm">← Previous</a>`);
  parts.push(`<span class="pagination-label">Page ${currentPage} of ${totalPages}</span>`);
  if (currentPage < totalPages) parts.push(`<a href="${esc(linkFor(currentPage + 1))}" class="btn btn-secondary btn-sm">Next →</a>`);
  return `<div class="pagination-nav">${parts.join("")}</div>`;
}

module.exports = { layout, loginPage, paginationHtml };
