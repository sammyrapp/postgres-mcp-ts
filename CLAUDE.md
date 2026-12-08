# postgres-mcp-ts

A TypeScript MCP (Model Context Protocol) server that exposes a PostgreSQL database to Claude and other MCP clients over HTTP. Auth is per-user: either a manually-issued API key, or (for most real people) self-signup via Google, gated by admin approval. Tool groups:
- **Schema/data tools** (`src/tools/postgres.ts`): `list_schemas`, `list_tables`, `describe_table`, and `query` (raw read-only SQL) — **all admin-only**, not even visible to regular users.
- **Admin/user-approval tools** (`src/tools/admin.ts`): `list_join_requests`, `set_user_approval`, `add_preapproved_user` — manage Google signups from chat instead of the admin web site (see **Google Signup & Admin Approval**). Admin-only.
- **Meal logging tools** (`src/tools/meals.ts`): `log_meal`, `update_meal`, `delete_meal`, `list_meals`, `get_meal_summary` — per-user calorie/macro tracking (see **Meal Logging**).
- **Task/todo tools** (`src/tools/tasks.ts`): `add_task`, `update_task`, `delete_task`, `list_tasks` — per-user task tracking with due dates and recurrence (see **Tasks**).
- **Peter's Pooper Plotter tools** (`src/tools/pooper.ts`): `log_bowel_movement`, `update_bowel_movement`, `delete_bowel_movement`, `list_bowel_movements`, `get_bowel_summary` — per-user bowel movement tracking (see **Peter's Pooper Plotter**).

Which tools a given session sees depends on the caller's `role` (admin-only tools) and their `toolsets` grants (`meals`/`todos`/`pooper`, independent of role) — see **Auth & Users**. A session is only created at all for an `approved` user — see **Google Signup & Admin Approval**.

## Stack

- **HTTP framework**: Hono + `@hono/node-server`
- **MCP transport**: `@hono/mcp` (JSR) — Streamable HTTP (POST/GET/DELETE on `/mcp`)
- **MCP SDK**: `@modelcontextprotocol/sdk`
- **Database client**: `postgres.js` (not Prisma/Knex)
- **Validation**: Zod (env config + tool input schemas)
- **Build**: tsup → `dist/index.js`
- **Runtime**: Node.js v24+ (see `.nvmrc`)

## Project Structure

```
src/
  index.ts        # Hono server, /mcp route, session map, auth middleware,
                  # the MCP OAuth endpoints (/authorize, /token, etc.)
  admin.ts        # Admin approval web site (Google-login gated) — see
                  # Admin Approval Site
  oauth.ts        # MCP OAuth 2.1 authorization server logic: dynamic client
                  # registration, PKCE, the Google token/userinfo exchange,
                  # access-token issuance/lookup (see Google Signup & Admin Approval)
  config.ts       # Zod-validated env vars (fails fast on startup)
  db.ts           # Shared postgres.js connection pool
  favicon.ts      # Hand-authored SVG icon, served at /favicon.ico and
                  # /favicon.svg — see Key Architecture Decisions
  mcp.ts          # MCP server factory — takes the calling McpUser, registers
                  # tools conditionally on role + toolsets (see Auth & Users)
  users.ts        # users table: create/list/rotate/grant/revoke/lookup-by-key,
                  # Google signup resolution + approval status (see Auth & Users)
  tools/
    postgres.ts       # Schema/data tools — all 4 are admin-only (see Auth & Users)
    admin.ts           # Admin-only user-approval tools (see Google Signup & Admin Approval)
    meals.ts          # Meal-logging tools + ensureMealLogsTable() bootstrap
    tasks.ts          # Task-tracking tools + ensureTasksTable() bootstrap
    notifications.ts  # Notification-settings tools + runNotificationCheck() (see Notifications)
    pooper.ts          # Peter's Pooper Plotter tools + ensureBowelLogsTable() bootstrap
scripts/
  manage-users.ts # CLI to add/list/rotate/activate/grant/revoke/remove/approve/deny/link MCP users
  smoke-test.ts   # HTTP integration tests — local by default, BASE_URL to target any server
  claude-test.sh  # Full local E2E test: starts the dev server if needed, connects to Claude, asks, disconnects, stops
  deploy.sh       # Build, push, and deploy to Google Cloud Run
sql/
  001_users.sql               # Reference copy of the users schema
  002_meal_logs.sql           # Reference copy of the meal_logs schema
  003_users_toolsets.sql      # toolsets column + one-time grandfather backfill (see Auth & Users)
  004_tasks.sql               # Reference copy of the tasks schema
  005_users_notifications.sql # notification_topic/notification_frequency columns (see Notifications)
  006_users_oauth.sql         # status/google_sub/google_email columns (see Google Signup & Admin Approval)
  007_oauth_tables.sql        # oauth_clients/oauth_auth_requests/oauth_tokens (see Google Signup & Admin Approval)
  008_bowel_logs.sql          # Reference copy of the bowel_logs schema (see Peter's Pooper Plotter)
  009_users_account_type.sql  # account_type column (see Auth & Users)
  010_users_name.sql          # name column, sourced from Google (see Auth & Users)
```

## Commands

```bash
npm run dev          # Dev server with hot reload (tsx watch)
npm run build        # Compile to dist/index.js via tsup
npm start            # Run production build
npm test             # HTTP smoke tests (smoke-test.ts)
npm run claude-test  # E2E test via Claude CLI (default prompt: "List all tables")
npm run claude-test -- "Describe the users table"
npm run manage-users -- add <username> [--admin] [--quiet]   # create/rotate a user, prints API key once
npm run manage-users -- list
npm run manage-users -- rotate <username>
npm run manage-users -- activate <username> | deactivate <username>
npm run manage-users -- set-role <username> user|admin
npm run manage-users -- set-account-type <username> human|service
npm run manage-users -- grant <username> meals|todos|pooper
npm run manage-users -- revoke <username> meals|todos|pooper
npm run manage-users -- remove <username>
npm run manage-users -- add <username> --toolsets=meals,todos,pooper   # grant at creation time
npm run manage-users -- add <username> --service   # bot/system account — see Auth & Users
npm run manage-users -- approve <username> | deny <username>   # same as the admin site/MCP tools
npm run manage-users -- link <username> <google-email>   # bootstrap: see Google Signup & Admin Approval
BASE_URL=https://mcp.rappahines.com npm run test          # check any deployed server, not just localhost
npm run test:prod                                          # shortcut: same, pointed at mcp.rappahines.com
```

## Environment Variables

Copy `.env.example` → `.env`. All values validated by Zod at startup.

```
DATABASE_HOST, DATABASE_PORT, DATABASE_USER, DATABASE_PASSWORD, DATABASE_NAME
PORT            # default 3000
HOST            # default 0.0.0.0
ROW_LIMIT       # max rows per query, default 100, bounded 1–10000
GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   # optional — OAuth 2.0 "Web application" client from GCP Console
PUBLIC_BASE_URL # optional — absolute URL this server is reachable at, e.g. https://mcp.rappahines.com —
                # used to build OAuth redirect/callback URLs and the .well-known metadata issuer
                # All three are optional: everything else (manual API keys, all domain tools) works
                # without them — only the Google-signup/admin-site routes return a clear 503 until set.
```

There is no shared auth secret in env anymore — see **Auth & Users** below.

## Auth & Users

- Every `/mcp` request must carry `Authorization: Bearer <token>`, where `<token>` is either a manually-issued API key or a Google-signup OAuth access token — both resolve to a row in the `users` table (see `src/users.ts`, schema in `sql/001_users.sql` + `sql/006_users_oauth.sql`). No shared `AUTH_TOKEN`.
- Manual keys are generated by `manage-users -- add <username>` and shown exactly once — only a SHA-256 hash is stored (`api_key_hash`), never the raw key. Google-signup-only users have no classic key at all (`api_key_hash` is nullable) and authenticate purely via OAuth access tokens — see **Google Signup & Admin Approval**.
- Each user has a `status` of `pending`, `approved`, or `denied` — only `approved` (and `is_active`) users can authenticate at all, by either method. Manually-created users default to `approved` (grandfathered automatically by the `status` column's `DEFAULT`); Google signups default to `pending` unless pre-approved by an admin.
- Each user has a `role` of `user` or `admin` (controls schema/query tools + the `as_user` override param + the new admin/user-approval tools) **and** a `toolsets` grant list (controls which domain tool groups — `meals`, `todos`, `pooper` — they can use at all). These are independent axes: **admins don't automatically get any toolset** — they need explicit grants exactly like anyone else, so an admin's day-to-day use looks like a normal user's, with the extra admin capabilities layered on top.
- `add` is idempotent: re-running it for an existing username rotates their key and reactivates them, and **resets their toolsets** to whatever `--toolsets=` says (default: none) — pass the flag if they should keep their existing grants.
- **How enforcement works**: the auth middleware resolves the caller to a `McpUser` (`c.get("mcpUser")`) once per HTTP request (every request, including ones resuming an existing session, must carry a valid token). At session creation, that caller is passed into `createMcpServer(caller)` (`src/mcp.ts`), which registers tools *conditionally* on `caller.role` and `caller.toolsets` — a tool a session isn't entitled to never appears in its `tools/list` at all (confirmed: calling it directly by name returns "Tool not found," not a permission error), and params like `as_user` are omitted from the schema entirely rather than rejected at call time. The identity is fixed for the life of a session (a session belongs to one person's token in practice); the per-request auth check is what immediately locks out a session if that key/token gets rotated/deactivated/denied mid-conversation.
- **Connecting from Claude**: a custom connector pointed at this server's `/mcp` URL now auto-discovers the Google OAuth flow (via `/.well-known/oauth-authorization-server`) and prompts "Sign in with Google" — no manual key entry needed for a brand-new person. Manually-issued API keys still work too (`Authentication: None`, then a `Request headers` entry — header `Authorization`, value `Bearer <api-key>`) and remain the only option for system/service accounts (see the `scheduler` user in **Notifications**). Rotating a manual key means removing and re-adding the connector — Claude doesn't allow editing auth on an existing custom connector.
- **`name`**: a user's `id` is a plain auto-incrementing `SERIAL` integer, not a UUID — the only UUIDs anywhere are ephemeral MCP *transport session* IDs (`randomUUID()` in `src/index.ts`, in-memory only, never persisted), which identify a live connection, not a person. `username` stays the one stable, unique, never-overwritten identifier (used in every grant/lookup/CLI command). `name` is a separate, purely informational column: Google's account display name, if their account has one, refreshed via `COALESCE` on every sign-in (`findOrCreateGoogleUser`) so a later rename on Google eventually shows up — never derived from or writing back to `username`. It's `NULL` for manual/service accounts and for a pre-approved row that hasn't signed in yet, since `add_preapproved_user`/`upsertPreapprovedUser` only ever has an email to work with, not a name.
- **`account_type`** (`human` or `service`, default `human`) is a third, independent axis from `role`/`toolsets` — it's not about what an account can *do*, just what kind of thing it *is*. A `human` account is a person who may eventually link Google sign-in; a `service` account (e.g. `scheduler`, see **Notifications**) is a bot that authenticates purely via its static API key, forever — `manage-users -- add <username> --service` sets it at creation, `set-account-type` changes it later. `setGoogleEmailForLinking` (the `link` CLI command) refuses on a `service` row — there's no person behind it to ever complete a Google sign-in, so linking one would just be a dead end. This exists mainly so an admin never has to guess, from a bare username in the `users` table or the admin site's listing, whether "no `google_sub` yet" means "hasn't signed in with Google yet" or "never will, it's a bot."
- **`toolsets` migration note**: this column was added after `users` already had production rows (`sql/003_users_toolsets.sql`). `ADD COLUMN IF NOT EXISTS` is safe to rerun forever (in `ensureUsersTable()`), but the one-time backfill that grandfathered existing users into `{'meals'}` (so nobody lost access they already had) was run once by hand via the Neon CLI — **never** make that backfill part of the repeatable bootstrap, or revoking `meals` from someone would get silently undone on the next server restart. (The later `status` column didn't need this treatment — see **Google Signup & Admin Approval**.)

## Google Signup & Admin Approval

Lets anyone connect with just the server's `/mcp` URL — Claude's custom connector auto-detects the MCP OAuth flow and redirects straight to Google, no pre-issued API key needed. Only an `approved` account can actually authenticate; a `denied` one gets a specific denial error right at connect time, not a generic failure.

**The OAuth flow** (`src/oauth.ts` + the routes in `src/index.ts`) implements the MCP-spec authorization-server side of OAuth 2.1 with PKCE:
- `GET /.well-known/oauth-authorization-server` — metadata the MCP client discovers (`authorization_endpoint`, `token_endpoint`, `registration_endpoint`, `S256`-only PKCE).
- `POST /register` — Dynamic Client Registration (RFC 7591): each connector instance registers itself into `oauth_clients`, no pre-provisioned client IDs. Public clients only, no secret.
- `GET /authorize` — validates the request, creates an `oauth_auth_requests` row (this is also where "our" authorization `code` is generated, before Google is even involved), then redirects to Google with our own `google_state` as Google's `state` param.
- `GET /oauth/google/callback` — Google redirects here. Exchanges Google's code for a token, fetches the profile, resolves/creates the user via `findOrCreateGoogleUser` (`src/users.ts`), then redirects back to the **original MCP client's** `redirect_uri`: with `code=<our code>` if `approved`, or with `error=access_denied` and a specific `error_description` ("...pending admin approval" / "...was denied") if not — the connection attempt fails right here for a non-approved user, it never reaches a working session.
- `POST /token` — PKCE-verified exchange of our authorization code for a long-lived (90 day) opaque access token, hashed into `oauth_tokens` (same SHA-256-hash-at-rest pattern as manual API keys). No refresh tokens in v1 — the client just re-runs `/authorize` once a token expires or is revoked.
- `src/users.ts`'s `findOrCreateGoogleUser` resolution order: (1) already linked by `google_sub` → use as-is (refreshing `name`, see below); (2) matches a row's pre-set `google_email` with `google_sub IS NULL` → **link** (sets `google_sub`, keeps that row's existing `role`/`status`/`toolsets` untouched) — this is the bootstrap path, see below; (3) otherwise, a brand-new row with `username` set directly to their email (no separate generated slug — email is already unique, enforced by the same `username UNIQUE` constraint, so there's nothing a generator would add), `status = 'pending'`, and `toolsets` defaulted to `DEFAULT_NEW_USER_TOOLSETS` (currently `meals`, `todos`, `pooper` — this is a "shared with friends" server, so new accounts get everything by default once approved, rather than needing a manual grant per toolset). Note this only applies to brand-new Google rows — manually-created accounts (`manage-users -- add`) still take an arbitrary username, since there's no email in play for something like `scheduler`.
- **`name` is refreshed on every `findOrCreateGoogleUser` call, not just signup** — including the `bySub` branch, which is a conditional `UPDATE ... RETURNING` rather than a plain `SELECT`, specifically so a later rename on Google gets picked up. In practice this means: full MCP (re-)authorizations and *every* admin-site login (its session cookie is only 12 hours, so `/admin/login` round-trips through Google far more often than the MCP flow's 90-day access tokens do) will pick up a changed or previously-missing name. There's no way to backfill `name` for an already-linked account without them going through Google again — we never persist Google's own access token (by design, to minimize what's stored), so there's nothing to re-query with out-of-band. If an existing account's `name` is still `NULL` and you want it now rather than waiting for their token to expire, they'd need to reconnect (remove + re-add the connector), or — if they're an admin — just log into `/admin` again.
- A later revocation (admin flips `approved` → `denied`, or deactivates) kills an already-issued access token on its very next use — `findUserByAccessToken` (`src/oauth.ts`) re-checks `status`/`is_active` live on every request, same generic collapse-to-401 behavior as manual keys. The specific "denied"/"pending" wording only ever appears at the `/authorize` redirect, not here.

**Bootstrapping the first admin** is the one tricky part: a brand-new Google signup always lands `pending`, and there'd be no admin yet to approve it. `manage-users -- link <username> <google-email>` (backed by `setGoogleEmailForLinking` in `src/users.ts`) pre-sets `google_email` on an **existing** manually-created row (e.g. your own admin account) so *that* row's first Google sign-in links to it instead of creating a new pending one — run this once, before relying on Google sign-in for anything admin-related.

**Approving/denying people** — three equivalent ways, pick whichever's convenient:
1. The admin web site at `/admin` (`src/admin.ts`) — Google-login gated, only works for an account that is both `role = 'admin'` and `status = 'approved'`. Lists every user, pending first; every row always shows both an **Approve** and a **Deny** button, so status is always changeable in either direction. Its own login is a first-party (non-PKCE) Google flow, separate from the MCP client flow above, using its own in-memory session cookie (`admin_session`) — no new persistence or signing secret, consistent with the existing in-memory session `Map` pattern and the already-required `--max-instances 1`.
2. Admin MCP tools (`src/tools/admin.ts`, see the top of this doc) — `list_join_requests`, `set_user_approval` (flip any user between pending/approved/denied, by username or Google email), and `add_preapproved_user` (pre-register someone by email *before* they've ever connected, so their first Google sign-in works immediately — or pre-deny them). This is the main point of them: an admin can approve people from a normal chat session without ever opening a browser.
3. `manage-users -- approve/deny <username>` — CLI equivalent, useful before either of the above is set up, or for scripting.

**Proactive pending-requests nudge**: `createMcpServer` (`src/mcp.ts`) is now `async` — at session start, if the caller is an admin, it queries `listJoinRequests("pending")` and threads the count into `buildInstructions(caller, pendingJoinRequests)`. If there's at least one, the instructions tell Claude to mention it unprompted, before the admin asks, and offer to list/approve/deny from there — same "ask Claude something plain and get proactive help" shape as the task-notification onboarding nudge (see **Notifications**), just keyed off a live DB count instead of a null column. Zero pending requests means zero extra instruction text, same silence-by-default philosophy.

**Manual GCP setup required** (not automatable via `gcloud`, see **GCP Access**): an OAuth consent screen (External, app name/support email) and an OAuth 2.0 Client ID of type "Web application" in Google Cloud Console, with authorized redirect URIs `<PUBLIC_BASE_URL>/oauth/google/callback` and `<PUBLIC_BASE_URL>/admin/oauth/callback`. Put the resulting Client ID/Secret into `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`.

## Meal Logging

Per-user calorie/macro tracking — the first real feature built on top of the auth system. Gated behind the `meals` toolset (see **Auth & Users**). Schema in `sql/002_meal_logs.sql` / `ensureMealLogsTable()` (`src/tools/meals.ts`):

```
meal_logs: id, user_id (FK -> users.id, ON DELETE CASCADE), meal_type
  (breakfast|lunch|dinner|snack|drink|misc, default misc), description
  (required — the meal title), notes (optional free text), calories
  (required), protein_g/carbs_g/fat_g (optional — estimates aren't always
  available), logged_at (when eaten, defaults now), created_at, updated_at
```

Tools (`src/tools/meals.ts`, factory `createMealTools(caller)`):
- `log_meal`, `update_meal`, `delete_meal` (single row only — no bulk delete), `list_meals` (filters: `date` or `startDate`/`endDate`, `mealType`, `limit`), `get_meal_summary` (totals/averages for a date or range, `byDay` for a per-day breakdown) — use this instead of summing `list_meals` output by hand.
- Every handler resolves which `user_id` to operate on via `resolveTargetUserId(caller, asUser)` — always the caller's own id, unless the caller is an admin and passed `as_user` (a username), which is looked up and validated. Non-admin callers never even have `as_user` in their tool schema (see Auth & Users above) — the parameter doesn't exist for them, not just rejected. Each tool's `description` string is also built per-caller (not static) so it never references `as_user` for a non-admin session either.
- `calories` is kcal, stated explicitly in tool descriptions to avoid the small-cal/kcal ambiguity.
- **`list_schemas`/`list_tables`/`describe_table` are admin-only too now**, alongside `query` — a regular user's only legitimate use case here is meal logging, so they don't need (and previously shouldn't have had) visibility into the raw schema, including the `users` table's structure.
- **NUMERIC/BIGINT come back as JS numbers, not strings**: `postgres.js` returns `NUMERIC` and `BIGINT` (`count(*)`, `sum()` of an integer column) as strings by default — its own documented bigint fix returns a native `BigInt`, which `JSON.stringify` can't serialize at all. `src/db.ts` registers custom type parsers for both (oids 1700 and 20) that parse to plain `number` instead — safe here since macros/counts/calorie sums never approach `Number.MAX_SAFE_INTEGER`. Keep this in mind if a future column ever needs true arbitrary-precision NUMERIC or BIGINT beyond that range.
- Cross-user access (wrong id, or an id that belongs to someone else) returns a generic "not found" — deliberately not "forbidden," so a caller can't distinguish "doesn't exist" from "exists but isn't yours."

## Tasks

Per-user task/todo tracking, gated behind the `todos` toolset. Schema in `sql/004_tasks.sql` / `ensureTasksTable()` (`src/tools/tasks.ts`):

```
tasks: id, user_id (FK -> users.id, ON DELETE CASCADE), name (required
  title), description/notes (optional), category (home|car|health|finance|
  personal|work|misc, default misc, fixed enum like meal_type), subcategory
  (free text, not constrained — too many to enumerate), due_date (date-only,
  optional), recurrence_interval (Postgres INTERVAL, optional — null means
  one-time), completed + completed_at, last_completed_at, created_at, updated_at
```

Tools (`src/tools/tasks.ts`, factory `createTaskTools(caller)`): `add_task`, `update_task`, `delete_task` (single row only), `list_tasks` (filters: `category`, `includeCompleted` default false, `dueDate`/`dueBefore`/`dueAfter`). Same ownership/`as_user`/cross-user-"not found" model as meals (see **Meal Logging** above) — `resolveTargetUserId` is duplicated between `meals.ts` and `tasks.ts` rather than shared, intentionally, to keep each toolset file self-contained.

**Recurring task completion** is the one non-obvious piece: there's no `is_recurring` boolean — a non-null `recurrence_interval` (e.g. `'1 month'`, `'2 weeks'`, parsed natively by Postgres) *is* what makes a task recurring. Marking a recurring task `completed: true` via `update_task` does **not** leave it completed — it rolls `due_date` forward by `recurrence_interval` and resets `completed` back to `false`, since the row represents the ongoing series, not one occurrence (chosen over creating a new row per completion, for simplicity — no completion history beyond one timestamp). That timestamp is `last_completed_at`, which is set on every completion (recurring or not) and **never cleared** — unlike `completed_at`, which reflects "currently completed since when" and goes back to `null` on a rollover or explicit un-completion. This is how a recurring task still carries at least one piece of completion history despite `completed`/`completed_at` resetting.

## Peter's Pooper Plotter

Per-user bowel movement tracking, gated behind the `pooper` toolset (see **Auth & Users**) — the first toolset whose tools don't follow the `meals`/`tasks` pattern 1:1 for `as_user`'s admin scoping only; everything else (ownership, cross-user "not found", factory shape) is identical. Schema in `sql/008_bowel_logs.sql` / `ensureBowelLogsTable()` (`src/tools/pooper.ts`):

```
bowel_logs: id, user_id (FK -> users.id, ON DELETE CASCADE), logged_at
  (defaults now), bristol_type (1-7, standard Bristol Stool Scale, optional),
  density_scale/pain_scale/difficulty_scale/viscosity_scale (each a custom
  1-10 scale, optional), color (free text, optional), blood_present
  (boolean, default false), volume (small|medium|large, default medium),
  notes (optional), created_at, updated_at
```

Tools (`src/tools/pooper.ts`, factory `createPooperTools(caller)`): `log_bowel_movement`, `update_bowel_movement`, `delete_bowel_movement` (single row only — no bulk delete), `list_bowel_movements` (filters: `date` or `startDate`/`endDate`, `limit`), `get_bowel_summary` (averages/counts for a date or range, `byDay` for a per-day breakdown).
- Every measurement field is optional — the point is to record whatever the user actually reports, not to demand every field every time (same philosophy as meals' optional macros).
- `bristol_type` is the standard clinical 1-7 scale; `density_scale`/`pain_scale`/`difficulty_scale` ("difficulty pinching out")/`viscosity_scale` are custom 1-10 scales with directionality spelled out in each field's own `.describe()` text (always 1 = low/easy/thin, 10 = high/severe/thick) so logging stays consistent across sessions.
- `blood_present` is deliberately its own boolean (not folded into `color` or `notes`) so it's easy to query/flag on its own.
- Granted automatically to new Google-signup accounts by default (see `DEFAULT_NEW_USER_TOOLSETS` in **Google Signup & Admin Approval**) — not the case for manually-created CLI users, who still default to no toolsets.

## Notifications

Push notifications for due/overdue tasks, via [ntfy.sh](https://ntfy.sh) — free, no signup, no API keys, just an HTTP POST to `https://ntfy.sh/<topic>` and anyone subscribed to that topic gets a push (app or browser, no install required — see `subscribeInstructions()` in `src/tools/notifications.ts` for the exact steps given to the user). Gated behind the `todos` toolset (it's meaningless without tasks).

Two new columns on `users` (`sql/005_users_notifications.sql`):
- `notification_topic` — generated once (`rh-todos-` + 6 random lowercase/digit chars, e.g. `rh-todos-k3n9pq`) the *first* time a user calls `set_task_notifications` at all, **including a decline** (`frequency: "off"`) — this is deliberate: it's what lets `notification_topic IS NULL` mean "never engaged with this feature," distinct from "engaged and it's currently off." The topic itself is never regenerated or cleared afterward, even across on/off changes, so turning notifications back on later doesn't require re-subscribing in the ntfy app.
- `notification_frequency` — `'daily'`, `'weekly'`, or `NULL` (paused/off).

Tools (`src/tools/notifications.ts`, factory `createNotificationTools(caller)`), always self-only (no `as_user` — this is tied to a specific device subscription, not something an admin can meaningfully set up for someone else):
- `set_task_notifications({frequency: 'daily'|'weekly'|'off'})` — daily = tasks due today or overdue; weekly = due in the next 7 days or overdue (a wider lookahead than daily, on purpose, since a weekly check-in should surface more than "just today").
- `get_notification_settings()` — read-only, shows current topic/frequency + resend the subscribe instructions.
- **Both handlers re-fetch the user row from the DB rather than trusting the `caller` object closed over at session creation.** This was a real bug caught during testing: `caller` is a snapshot from session start, so without re-fetching, `get_notification_settings` right after `set_task_notifications` (same session) showed stale "not subscribed" — and worse, `set_task_notifications` itself would have regenerated a new topic on every call within a session instead of reusing the persisted one, since it also read the stale snapshot to decide whether one already existed.

**Prompting the user, without nagging**: `buildInstructions()` (`src/mcp.ts`) only tells Claude to proactively mention notifications when `caller.notification_topic` is null (i.e. this user has never engaged with the feature at all). It's explicit that Claude should ask at most once, and — whatever happens, including the user just not responding — call `set_task_notifications` with *some* value (`'off'` for a decline/non-response) so the topic gets generated and this stops being suggested in future sessions. Since `instructions` is only rebuilt fresh at session start from current DB state, this naturally stops recurring once the user has been asked, without needing any additional "have I asked before" tracking.

**The scheduled check itself is a plain HTTP route, not an MCP tool** — `POST /internal/check-task-notifications?frequency=daily|weekly` in `src/index.ts`, protected by the same Bearer auth as `/mcp` but additionally admin-only (checked in the handler, not via the tool-visibility mechanism, since this isn't part of the MCP protocol surface at all). Calls `runNotificationCheck(frequency)`, which finds every user subscribed at that cadence, checks their due tasks, and skips sending entirely if there's nothing due (no "all clear!" spam). Intended caller: **Cloud Scheduler**, via one dedicated `scheduler` admin system user whose key only that job ever uses — two scheduler jobs (one daily, one weekly), each an HTTP target hitting this route with `Authorization: Bearer <scheduler's key>` and the matching `frequency` query param. See **GCP Access** for the actual `gcloud scheduler jobs create` commands once set up.

## Key Architecture Decisions

- **Why Hono over Express**: `@hono/mcp` middleware prevents double-processing of requests and auto-detects request operation type. (Switched in commit `26388c6`.)
- **Sessions**: in-memory `Map<string, Transport>` keyed by UUID. No persistence — sessions are per-server-process.
- **Read-only enforcement**: all queries run inside `BEGIN READ ONLY` transactions at the DB level, not just application logic.
- **LIMIT injection**: if a SELECT query has no LIMIT clause, one is automatically appended using `ROW_LIMIT`.
- **Single shared pool**: one `postgres.js` pool (max 10 conns) shared across all MCP sessions.
- **Per-user auth**: replaced the single shared `AUTH_TOKEN` with per-user hashed API keys in `users`, so each caller has a distinct, verifiable identity instead of one bearer secret everyone shares. Google-signup OAuth access tokens (see **Google Signup & Admin Approval**) are a second, parallel credential type resolving to the exact same `McpUser` identity — the auth middleware tries both, manual keys first.
- **Full MCP OAuth server, not a "verify-then-hand-out-a-key" hybrid**: Google is used to authenticate the *connector's* own OAuth dance (dynamic client registration + PKCE + token issuance all implemented in `src/oauth.ts`), not just as a one-time identity check before manually copying a key into place. Chosen so a brand-new person never has to leave Claude's connector UI at all — the trade-off is a meaningfully bigger surface (an actual authorization-server implementation) than the simpler alternative.
- **Approval status gates authentication itself, not tool visibility**: `status` (`pending`/`approved`/`denied`) is checked inside `findUserByApiKey`/`findUserByAccessToken`, so a non-approved user never gets a session at all — there's no "logged in but with no tools" state to design around, consistent with the role/toolset visibility philosophy below.
- **Role/toolset-based tool visibility over runtime rejection**: `createMcpServer(caller)` registers different tools/schemas per role *and* per toolset grant rather than always registering everything and checking permissions inside handlers. Deliberate — an LLM acting for a user without some capability should never see (and try, and get confused by rejecting) a tool it can't use.
- **Toolsets are independent of role**: `role` (admin/user) and `toolsets` (meals/todos/pooper) are two separate axes, not a hierarchy — being admin doesn't imply any toolset access, by design (see **Auth & Users**).
- **Admin approval has three equivalent front ends on purpose** (web site, MCP tools, CLI) — the web site was the original design, but an admin working from a normal chat session shouldn't have to switch to a browser just to approve someone; all three call the same `src/users.ts` functions, so there's exactly one source of truth for the actual approve/deny logic.
- **Server `instructions`**: `createMcpServer` sets the MCP `initialize` response's `instructions` field (`buildInstructions(caller)`, `src/mcp.ts`) — a one-time session-start orientation (what the two tool groups are, that meal tools auto-scope to the caller, meal_type/macro conventions), also varied by role. This is distinct from and complements each tool/field's own Zod `.describe()` text, which the model already sees per tool-call regardless.
- **Server `name`/`title`**: the `McpServer` constructor's `serverInfo` (`src/mcp.ts`) is `{ name: "Sam MCP", title: "Sam MCP", version: "1.0.0" }` — both set to the same friendly string rather than a project-y slug like the old `postgres-mcp-ts`, since this is what identifies the server to an LLM/client, not a package name. (`package.json`'s `name` is unrelated and stays `postgres-mcp-ts` — that's the npm/build identity, not the MCP identity.) Note: Claude's own connector list may still show a domain-derived label (e.g. "Rappahines MCP" for `mcp.rappahines.com`) when a connector was added by URL alone, regardless of `serverInfo` — that naming is entirely client-side and isn't driven by this field.
- **Favicon/icon**: `src/favicon.ts` is a hand-authored SVG monogram (no image library or build step needed), served identically at both `GET /favicon.ico` and `GET /favicon.svg` (`src/index.ts`) — browsers/crawlers key off `Content-Type: image/svg+xml`, not the URL's extension, so one asset covers both conventional lookup paths. Also referenced two other places: the admin site's `<link rel="icon">` (`src/admin.ts`), and `serverInfo.icons` in `src/mcp.ts` (the MCP spec's `Implementation.icons` field, added in revision `2025-11-25` via SEP-973) — the latter only set when `PUBLIC_BASE_URL` is configured, since an icon `src` needs to be an absolute URL. As of writing, Claude's custom-connector UI doesn't render either a server's `icons` field or its favicon (confirmed via a public GitHub issue) — this only matters today if the server is ever submitted to Anthropic's public MCP directory, which pulls its icon from the Google-indexed favicon at the server's URL, not from `serverInfo` at all.

## Adding a New Tool

- **Not user-scoped** (schema/metadata-style): add the definition to `src/tools/postgres.ts` — `description`, `schema` as a Zod shape, `handler` returning `toText(...)` — then register unconditionally in `src/mcp.ts`.
- **Not user-scoped, but admin-only** (manages global state like the `users` table itself): follow `src/tools/admin.ts` — same static-object shape as `postgres.ts` (no per-caller factory needed since there's no "caller's own data" to scope to), but register only inside the `if (isAdmin)` block in `src/mcp.ts`, same as the schema/query tools.
- **User-scoped** (owns rows per-user, like meals/tasks/pooper): follow `src/tools/meals.ts` or `tools/tasks.ts` — a `createXTools(caller)` factory so handlers close over the caller and can resolve `resolveTargetUserId`-style scoping, and register conditionally in `src/mcp.ts`. If it's a genuinely new toolset (not an addition to meals/todos/pooper), add it to the `Toolset` union in `src/users.ts` and gate registration on `caller.toolsets.includes(...)`. Consider whether it should go in `DEFAULT_NEW_USER_TOOLSETS` too (see **Google Signup & Admin Approval**) — a new toolset is NOT granted to existing users automatically either way, only to brand-new Google signups going forward.
- Admin-only tools/params: only register/include them when `caller.role === "admin"` — don't register-then-reject.

## Testing Notes

- Smoke tests (`npm test`) hit a live server — make sure `npm run dev` or `npm start` is running first, and `.env` is configured. Point at a remote server instead via `BASE_URL=<url> npm test` (or `npm run test:prod` for the deployed custom domain).
- `claude-test.sh` (`npm run claude-test`) is a full local E2E test: starts the dev server if one isn't already running (and only stops what it started), connects it to Claude as a custom MCP, runs a prompt, prints the answer, disconnects, cleans up.

## Database Access (Neon)

Neon has no built-in migration system — it's just Postgres. Schema changes are applied manually; there's no migration framework in this project (no Prisma/node-pg-migrate/Flyway). The `sql/` directory holds reference SQL (documentation of what schema should exist), and where possible the same statement is also run idempotently at app/CLI startup (e.g. `CREATE TABLE IF NOT EXISTS` in `ensureUsersTable()`, `src/users.ts`) so first-time setup needs no manual step. Anything beyond an additive `CREATE TABLE IF NOT EXISTS` (e.g. `ALTER TABLE`) has no auto-apply path — add a new file under `sql/` for reference, then run it by hand.

The Neon CLI (`neon`, authenticated as sambrappaport) is available in this environment and can run SQL directly against the database — use it to verify schema/data or apply manual changes without going through the app:

```bash
neon psql --project-id rough-haze-46193679 --pooled -- -c "SELECT * FROM users;"
```

- Project: `shared-with-friends` (`rough-haze-46193679`), org `org-small-silence-75760406`
- Single branch: `production` (`br-lingering-resonance-a4jyebw6`) — no dev/staging branch exists yet, so any SQL run here hits the same database the running app uses

## GCP Access (gcloud CLI)

The `gcloud` CLI is available in this environment, authenticated as `sambrappaport@gmail.com` — use it as needed to investigate or verify deployment state (e.g. `gcloud projects list`, `gcloud run services list --project <id>`) rather than guessing. This is a personal project, unrelated to any employer/company GCP projects that may also be visible under this account — don't assume shared context between them. Note: the OAuth consent screen + OAuth 2.0 Client ID needed for **Google Signup & Admin Approval** is NOT something `gcloud` can create end-to-end — that one's a manual Console step.

Deployed to Cloud Run in project `sam-mcp-server`, region `us-east4`, service `postgres-mcp`. Reachable at:
- Cloud Run URLs (both work, same service): `https://postgres-mcp-934391638961.us-east4.run.app` and `https://postgres-mcp-hg7t4yjyaa-uk.a.run.app`
- Custom domain: **`https://mcp.rappahines.com`** — this is the one to use for real connections; append `/mcp` for the MCP endpoint. DNS is on Cloudflare (nameservers `bart`/`crystal.ns.cloudflare.com`) — the `mcp` CNAME to `ghs.googlehosted.com.` must be **DNS-only, not proxied** (grey cloud), or Google can't see the real record to issue/validate the managed cert.
- Domain mapping status: `gcloud beta run domain-mappings describe --domain mcp.rappahines.com --region us-east4 --project sam-mcp-server`
- **Production logs** (use this to debug anything seen while testing against prod): `gcloud run services logs read postgres-mcp --region us-east4 --project sam-mcp-server --limit 50` — includes Hono's request logger output and this app's own `console.log`s (e.g. `[session] opened/closed ...`). Add `--log-filter="severity>=ERROR"` to narrow to failures, or omit `--limit` and add a time window flag for a wider search.

## Deployment

**Database**: NeonDB (serverless Postgres). Use their pooled connection string in `.env`. Keep postgres.js pool `max` at 10 or lower.

**Server**: Google Cloud Run. `scripts/deploy.sh` handles build, push to Artifact Registry, and deploy — reads `GCP_PROJECT_ID`, `GCP_REGION`, `GCP_SERVICE_NAME`, `GCP_IMAGE_NAME` from `.env`. Build happens remotely via Cloud Build (`gcloud builds submit`) — no local Docker needed.
- Multi-stage Dockerfile: builder compiles TS, production stage runs only `dist/` + prod deps
- Cloud Run injects `PORT=8080`; app reads it automatically via `config.ts`
- `--max-instances 1` is required — sessions are in-memory, multiple instances would break the MCP session model
- **Gotcha**: `deploy.sh` does `source .env` — literal bash execution, not a dotenv parser. Any `.env` value containing a shell-special character (e.g. `DATABASE_SSL_PARAMS`'s `&`) **must be quoted**, or bash silently mangles it (an unquoted `&` backgrounds the assignment, so the variable never makes it into the shell's environment at all — and thus never reaches `--set-env-vars`). This bit us once already: the deployed container crashed on startup with a Postgres "connection is insecure" error because `DATABASE_SSL_PARAMS` silently vanished this way. `.env.example` documents the quoting requirement.

```bash
bash scripts/deploy.sh
```

## Current Work

Google signup + admin approval, and Peter's Pooper Plotter (see **Google Signup & Admin Approval**, **Peter's Pooper Plotter**) just landed. **The GCP OAuth consent screen and OAuth 2.0 Client ID still need to be created manually** (see that section's "Manual GCP setup required") before `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` exist to put in `.env`/Cloud Run — nothing OAuth-related will work until that's done. **The `link` bootstrap step also still needs to be run once** for the first admin account before relying on the admin site or Google sign-in for anything admin-related.

Push notifications (see **Notifications**) landed on top of task tracking before that — daily/weekly due-task digests via ntfy.sh. The scheduled route and code are deployed; **the actual Cloud Scheduler jobs and the dedicated `scheduler` system user still need to be created** (one-time `gcloud` setup, not part of `deploy.sh`) — check **GCP Access** for whether that's been done yet.

Task tracking (see **Tasks**) landed alongside a generalized per-user toolset access model (see **Auth & Users**) — `meals`, `todos`, and now `pooper` are independently grantable per user. Meal logging (see **Meal Logging**) landed before that.

Not yet built:
- Some tables may eventually be marked public/readable by everyone regardless of user, bypassing per-user scoping — not designed yet, not needed until a user-owned table exists that isn't private.
- Per-task individual reminder settings (distinct from the daily/weekly digest) — mentioned as a future "ideal" by the user, explicitly deferred in favor of the simpler digest model for now.
- OAuth refresh tokens — access tokens are long-lived (90 days) but don't auto-refresh; a client just re-runs `/authorize` once one expires or is revoked. Fine for now, revisit if that proves annoying in practice.

## Known Issues / TODOs

- `ROW_LIMIT` default in `src/config.ts` is `20`; keep this doc in sync if that changes (previously drifted to say `100`).
