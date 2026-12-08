import { Hono, type MiddlewareHandler } from "hono";
import { logger } from "hono/logger";
import { serve } from "@hono/node-server";
import { randomUUID } from "node:crypto";
import { StreamableHTTPTransport } from "@hono/mcp";
import { createMcpServer } from "./mcp.js";
import { config } from "./config.js";
import { ensureUsersTable, findUserByApiKey, type McpUser } from "./users.js";
import { ensureMealLogsTable } from "./tools/meals.js";
import { ensureTasksTable } from "./tools/tasks.js";
import { ensureBowelLogsTable } from "./tools/pooper.js";
import { runNotificationCheck } from "./tools/notifications.js";
import {
  ensureOAuthTables,
  registerClient,
  getClient,
  createAuthRequest,
  buildGoogleAuthUrl,
  resolveAuthRequestFromGoogle,
  exchangeCodeForToken,
  findUserByAccessToken,
  GoogleNotConfiguredError,
} from "./oauth.js";
import { adminApp } from "./admin.js";
import { FAVICON_SVG } from "./favicon.js";

await ensureUsersTable();
await ensureMealLogsTable();
await ensureTasksTable();
await ensureBowelLogsTable();
await ensureOAuthTables();

type AppEnv = { Variables: { mcpUser: McpUser } };
const app = new Hono<AppEnv>();
app.use("*", logger());

// --- Auth middleware — every caller must present a valid per-user API key
// (manually issued) or OAuth access token (minted via the Google signup
// flow below). Either resolves the same way from here on. ---
const authMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = c.req.header("authorization");
  const token = auth?.match(/^Bearer\s+(.+)$/)?.[1];
  if (!token) return c.json({ error: "Unauthorized" }, 401);

  const user = (await findUserByApiKey(token)) ?? (await findUserByAccessToken(token));
  if (!user) return c.json({ error: "Unauthorized" }, 401);

  c.set("mcpUser", user);
  await next();
};
app.use("/mcp", authMiddleware);
app.use("/mcp/*", authMiddleware);

// --- Admin approval web site (Google-login gated) ---
app.route("/admin", adminApp);

// --- MCP OAuth 2.1 authorization server — lets a connector sign a new or
// returning user in with Google with no pre-issued API key. See CLAUDE.md
// "Auth & Users" for the full flow. ---
app.get("/.well-known/oauth-authorization-server", (c) => {
  if (!config.PUBLIC_BASE_URL) {
    return c.json({ error: "Google OAuth is not configured on this server yet" }, 503);
  }
  const issuer = config.PUBLIC_BASE_URL;
  return c.json({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  });
});

// Dynamic client registration (RFC 7591) — public clients, no secret.
app.post("/register", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0) {
    return c.json({ error: "invalid_client_metadata" }, 400);
  }
  const client = await registerClient({
    client_name: typeof body.client_name === "string" ? body.client_name : undefined,
    redirect_uris: body.redirect_uris,
  });
  return c.json(client, 201);
});

app.get("/authorize", async (c) => {
  const responseType = c.req.query("response_type");
  const clientId = c.req.query("client_id");
  const redirectUri = c.req.query("redirect_uri");
  const codeChallenge = c.req.query("code_challenge");
  const codeChallengeMethod = c.req.query("code_challenge_method");
  const state = c.req.query("state");

  if (responseType !== "code" || !clientId || !redirectUri || !codeChallenge) {
    return c.json({ error: "invalid_request" }, 400);
  }
  if (codeChallengeMethod !== "S256") {
    return c.json(
      { error: "invalid_request", error_description: "code_challenge_method must be S256" },
      400
    );
  }

  const client = await getClient(clientId);
  if (!client || !client.redirect_uris.includes(redirectUri)) {
    return c.json({ error: "invalid_client" }, 400);
  }

  const { googleState } = await createAuthRequest({
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallengeMethod,
    state: state ?? undefined,
  });

  try {
    return c.redirect(buildGoogleAuthUrl(googleState, "/oauth/google/callback"));
  } catch (err) {
    if (err instanceof GoogleNotConfiguredError) {
      return c.json({ error: "temporarily_unavailable", error_description: err.message }, 503);
    }
    throw err;
  }
});

app.get("/oauth/google/callback", async (c) => {
  const googleState = c.req.query("state");
  const googleCode = c.req.query("code");
  if (!googleState || !googleCode) return c.text("Missing state or code from Google", 400);

  let resolved;
  try {
    resolved = await resolveAuthRequestFromGoogle(googleState, googleCode);
  } catch (err) {
    if (err instanceof GoogleNotConfiguredError) {
      return c.text(`Login failed — ${err.message}.`, 503);
    }
    console.error("[oauth] failed to resolve Google callback:", err);
    return c.text("Login failed — the request may have expired. Please try connecting again.", 400);
  }

  const redirectUrl = new URL(resolved.redirect_uri);
  if (resolved.state) redirectUrl.searchParams.set("state", resolved.state);

  // Only an approved user gets a working code — pending/denied fail the
  // connection attempt right here, with a specific reason, rather than
  // silently succeeding into a session with no tools.
  if (resolved.user.status === "pending") {
    redirectUrl.searchParams.set("error", "access_denied");
    redirectUrl.searchParams.set("error_description", "Your request to join is pending admin approval.");
    return c.redirect(redirectUrl.toString());
  }
  if (resolved.user.status === "denied") {
    redirectUrl.searchParams.set("error", "access_denied");
    redirectUrl.searchParams.set("error_description", "Your request to join was denied.");
    return c.redirect(redirectUrl.toString());
  }

  redirectUrl.searchParams.set("code", resolved.code);
  return c.redirect(redirectUrl.toString());
});

app.post("/token", async (c) => {
  const contentType = c.req.header("content-type") ?? "";
  const body = contentType.includes("application/json")
    ? await c.req.json()
    : Object.fromEntries((await c.req.formData()).entries());

  const { grant_type, code, redirect_uri, client_id, code_verifier } = body as Record<string, string>;
  if (grant_type !== "authorization_code" || !code || !redirect_uri || !client_id || !code_verifier) {
    return c.json({ error: "invalid_request" }, 400);
  }

  try {
    const token = await exchangeCodeForToken({ code, redirect_uri, client_id, code_verifier });
    return c.json({ access_token: token.access_token, token_type: "Bearer", expires_in: token.expires_in });
  } catch {
    return c.json({ error: "invalid_grant" }, 400);
  }
});

// --- Session store ---
const sessions = new Map<string, { transport: StreamableHTTPTransport; userId: number }>();

// --- MCP endpoint — handles POST, GET, DELETE ---
app.all("/mcp", async (c) => {
  const sessionId = c.req.header("mcp-session-id");

  // Resume existing session
  if (sessionId) {
    const session = sessions.get(sessionId);
    if (!session) return c.json({ error: "Session not found" }, 404);
    // Critical check: a valid token only proves *some* approved user is
    // calling, not that it's the same person this session's tools were
    // built for (admin gating, as_user scoping, etc. are all decided once,
    // at session creation — see createMcpServer). Without this, anyone who
    // obtains any live Mcp-Session-Id (a stale one from a client that
    // doesn't fully reset on reconnect, a leaked header, etc.) would ride
    // into another user's already-privileged session. Treat a mismatch
    // exactly like "session not found" — it forces the client to
    // re-initialize, which builds a fresh session scoped to its own caller.
    if (session.userId !== c.get("mcpUser").id) {
      console.warn(
        `[session] rejected ${sessionId} — belongs to user ${session.userId}, request authenticated as ${c.get("mcpUser").id}`
      );
      return c.json({ error: "Session not found" }, 404);
    }
    return session.transport.handleRequest(c as any); // type-only cast: @hono/mcp uses @jsr/hono__hono types
  }

  // GET / DELETE without a session ID is invalid
  if (c.req.method !== "POST") {
    return c.json({ error: "Missing Mcp-Session-Id header" }, 400);
  }

  // New session — transport validates the initialize request internally.
  // Tools are bound to the caller identified on this request; that
  // identity is fixed for the life of the session (a session belongs to
  // one person's API key for its whole lifetime in practice), while the
  // auth middleware still re-verifies the key on every subsequent request.
  const caller = c.get("mcpUser");
  const transport = new StreamableHTTPTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => {
      sessions.set(id, { transport, userId: caller.id });
      console.log(`[session] opened ${id} for '${caller.username}' — active: ${sessions.size}`);
    },
    onsessionclosed: (id) => {
      sessions.delete(id);
      console.log(`[session] closed ${id} — active: ${sessions.size}`);
    },
  });

  const server = await createMcpServer(caller);
  await server.connect(transport);
  return transport.handleRequest(c as any); // type-only cast: @hono/mcp uses @jsr/hono__hono types
});

// --- Health check ---
app.get("/health", (c) => c.json({ status: "ok", sessions: sessions.size }));

// --- Favicon — same SVG at both conventional paths; content-type is what
// browsers/crawlers actually key off, not the URL's extension. ---
app.get("/favicon.ico", (c) => c.body(FAVICON_SVG, 200, { "Content-Type": "image/svg+xml" }));
app.get("/favicon.svg", (c) => c.body(FAVICON_SVG, 200, { "Content-Type": "image/svg+xml" }));

// --- Scheduled notification check — called by Cloud Scheduler, not a normal
// MCP tool. Same Bearer auth as everything else, but admin-only: only the
// dedicated 'scheduler' system user's key should ever call this. ---
app.post("/internal/check-task-notifications", authMiddleware, async (c) => {
  const caller = c.get("mcpUser");
  if (caller.role !== "admin") return c.json({ error: "Forbidden" }, 403);

  const frequency = c.req.query("frequency");
  if (frequency !== "daily" && frequency !== "weekly") {
    return c.json({ error: "frequency must be 'daily' or 'weekly'" }, 400);
  }

  const result = await runNotificationCheck(frequency);
  console.log(`[notifications] ${frequency} check: ${result.notified}/${result.checked} notified`);
  return c.json(result);
});

// --- Fallback error handler — turns any otherwise-uncaught throw (e.g. a
// Google-not-configured error from a code path without its own try/catch)
// into a clean JSON response instead of Hono's default. ---
app.onError((err, c) => {
  console.error(err);
  if (err instanceof GoogleNotConfiguredError) {
    return c.json({ error: "temporarily_unavailable", error_description: err.message }, 503);
  }
  return c.json({ error: err.message }, 500);
});

// --- Start ---
serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, () => {
  console.log(`MCP server listening on http://${config.HOST}:${config.PORT}/mcp`);
  console.log(`Health check:        http://${config.HOST}:${config.PORT}/health`);
});
