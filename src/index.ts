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
import { runNotificationCheck } from "./tools/notifications.js";

await ensureUsersTable();
await ensureMealLogsTable();
await ensureTasksTable();

type AppEnv = { Variables: { mcpUser: McpUser } };
const app = new Hono<AppEnv>();
app.use("*", logger());

// --- Auth middleware — every caller must present a valid per-user API key ---
const authMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = c.req.header("authorization");
  const token = auth?.match(/^Bearer\s+(.+)$/)?.[1];
  if (!token) return c.json({ error: "Unauthorized" }, 401);

  const user = await findUserByApiKey(token);
  if (!user) return c.json({ error: "Unauthorized" }, 401);

  c.set("mcpUser", user);
  await next();
};
app.use("/mcp", authMiddleware);
app.use("/mcp/*", authMiddleware);

// --- Session store ---
const sessions = new Map<string, StreamableHTTPTransport>();

// --- MCP endpoint — handles POST, GET, DELETE ---
app.all("/mcp", async (c) => {
  const sessionId = c.req.header("mcp-session-id");

  // Resume existing session
  if (sessionId) {
    const transport = sessions.get(sessionId);
    if (!transport) return c.json({ error: "Session not found" }, 404);
    return transport.handleRequest(c as any); // type-only cast: @hono/mcp uses @jsr/hono__hono types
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
      sessions.set(id, transport);
      console.log(`[session] opened ${id} for '${caller.username}' — active: ${sessions.size}`);
    },
    onsessionclosed: (id) => {
      sessions.delete(id);
      console.log(`[session] closed ${id} — active: ${sessions.size}`);
    },
  });

  const server = createMcpServer(caller);
  await server.connect(transport);
  return transport.handleRequest(c as any); // type-only cast: @hono/mcp uses @jsr/hono__hono types
});

// --- Health check ---
app.get("/health", (c) => c.json({ status: "ok", sessions: sessions.size }));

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

// --- Start ---
serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, () => {
  console.log(`MCP server listening on http://${config.HOST}:${config.PORT}/mcp`);
  console.log(`Health check:        http://${config.HOST}:${config.PORT}/health`);
});
