import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { randomBytes } from "node:crypto";
import { config } from "./config.js";
import { exchangeGoogleCode, fetchGoogleProfile, buildGoogleAuthUrl, GoogleNotConfiguredError } from "./oauth.js";
import { findOrCreateGoogleUser, listJoinRequests, setUserStatus, type AdminUserRow } from "./users.js";

const SESSION_COOKIE = "admin_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const LOGIN_ATTEMPT_TTL_MS = 10 * 60 * 1000;
const ADMIN_CALLBACK_PATH = "/admin/oauth/callback";

// In-memory, consistent with the existing MCP `sessions` Map in index.ts and
// the already-required `--max-instances 1` Cloud Run constraint — no new
// persistence or signing secret needed for a single-process server.
const sessions = new Map<string, { userId: number; expiresAt: number }>();
const pendingLogins = new Map<string, number>(); // Google `state` -> expiresAt

const isHttps = config.PUBLIC_BASE_URL?.startsWith("https://") ?? true;

function randomToken(): string {
  return randomBytes(24).toString("base64url");
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);
}

function page(body: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>Sam MCP admin</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif; max-width: 900px;
         margin: 2rem auto; padding: 0 1rem; color: #1f2937; }
  table { width: 100%; border-collapse: collapse; margin-top: 1rem; }
  th, td { text-align: left; padding: 0.5rem 0.75rem; border-bottom: 1px solid #e5e7eb; }
  .status-pending { color: #b45309; font-weight: 600; }
  .status-approved { color: #15803d; font-weight: 600; }
  .status-denied { color: #b91c1c; font-weight: 600; }
  form { display: inline; }
  button { margin-right: 0.35rem; padding: 0.3rem 0.7rem; cursor: pointer; border-radius: 4px;
            border: 1px solid #d1d5db; background: #f9fafb; }
  button:hover { background: #f3f4f6; }
  header { display: flex; justify-content: space-between; align-items: baseline; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

function requireAdminSession(c: Context): { userId: number } | null {
  const sessionId = getCookie(c, SESSION_COOKIE);
  if (!sessionId) return null;
  const session = sessions.get(sessionId);
  if (!session || session.expiresAt < Date.now()) {
    if (sessionId) sessions.delete(sessionId);
    return null;
  }
  return session;
}

export const adminApp = new Hono();

adminApp.get("/", async (c) => {
  if (!requireAdminSession(c)) return c.redirect("/admin/login");

  const rows = await listJoinRequests();
  const tableRows = rows
    .map(
      (u: AdminUserRow) => `<tr>
        <td>${escapeHtml(u.username)}</td>
        <td>${escapeHtml(u.name ?? "—")}</td>
        <td>${escapeHtml(u.google_email ?? "—")}</td>
        <td class="status-${u.status}">${u.status}</td>
        <td>${u.role}</td>
        <td>${u.account_type}</td>
        <td>${new Date(u.created_at).toLocaleString()}</td>
        <td>
          <form method="post" action="/admin/users/${u.id}/approve"><button>Approve</button></form>
          <form method="post" action="/admin/users/${u.id}/deny"><button>Deny</button></form>
        </td>
      </tr>`
    )
    .join("\n");

  return c.html(
    page(`
      <header>
        <h1>Join requests</h1>
        <form method="post" action="/admin/logout"><button>Log out</button></form>
      </header>
      <table>
        <thead><tr><th>Username</th><th>Name</th><th>Google email</th><th>Status</th><th>Role</th><th>Account type</th><th>Created</th><th>Actions</th></tr></thead>
        <tbody>${tableRows || '<tr><td colspan="8">No users yet.</td></tr>'}</tbody>
      </table>
    `)
  );
});

adminApp.get("/login", (c) => {
  const state = randomToken();
  pendingLogins.set(state, Date.now() + LOGIN_ATTEMPT_TTL_MS);
  try {
    return c.redirect(buildGoogleAuthUrl(state, ADMIN_CALLBACK_PATH));
  } catch (err) {
    const message = err instanceof GoogleNotConfiguredError ? err.message : "Unknown error";
    return c.html(page(`<h1>Can't log in yet</h1><p>${escapeHtml(message)}</p>`), 503);
  }
});

adminApp.get("/oauth/callback", async (c) => {
  const state = c.req.query("state");
  const code = c.req.query("code");
  if (!state || !code || !pendingLogins.has(state)) {
    return c.html(
      page('<h1>Login failed</h1><p>Invalid or expired login attempt. <a href="/admin/login">Try again</a>.</p>'),
      400
    );
  }
  const expiresAt = pendingLogins.get(state)!;
  pendingLogins.delete(state);
  if (expiresAt < Date.now()) {
    return c.html(
      page('<h1>Login failed</h1><p>That login attempt expired. <a href="/admin/login">Try again</a>.</p>'),
      400
    );
  }

  let user: AdminUserRow;
  try {
    const googleTokens = await exchangeGoogleCode(code, ADMIN_CALLBACK_PATH);
    const profile = await fetchGoogleProfile(googleTokens.access_token);
    user = await findOrCreateGoogleUser(profile);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return c.html(page(`<h1>Login failed</h1><p>${escapeHtml(message)}</p>`), 400);
  }

  if (user.role !== "admin" || user.status !== "approved") {
    return c.html(
      page("<h1>Not authorized</h1><p>This Google account isn't an approved admin on this server.</p>"),
      403
    );
  }

  const sessionId = randomToken();
  sessions.set(sessionId, { userId: user.id, expiresAt: Date.now() + SESSION_TTL_MS });
  setCookie(c, SESSION_COOKIE, sessionId, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    path: "/admin",
    maxAge: SESSION_TTL_MS / 1000,
  });
  return c.redirect("/admin");
});

adminApp.post("/users/:id/approve", async (c) => {
  if (!requireAdminSession(c)) return c.redirect("/admin/login");
  await setUserStatus(Number(c.req.param("id")), "approved");
  return c.redirect("/admin");
});

adminApp.post("/users/:id/deny", async (c) => {
  if (!requireAdminSession(c)) return c.redirect("/admin/login");
  await setUserStatus(Number(c.req.param("id")), "denied");
  return c.redirect("/admin");
});

adminApp.post("/logout", (c) => {
  const sessionId = getCookie(c, SESSION_COOKIE);
  if (sessionId) sessions.delete(sessionId);
  deleteCookie(c, SESSION_COOKIE, { path: "/admin" });
  return c.redirect("/admin/login");
});
