import { randomBytes, createHash } from "node:crypto";
import { sql } from "./db.js";

export type Role = "user" | "admin";
export type Toolset = "meals" | "todos" | "pooper";
export const TOOLSETS: readonly Toolset[] = ["meals", "todos", "pooper"];
// What a brand-new Google-signup account gets granted automatically (once
// approved) — this is a "shared with friends" server, so new users get
// everything by default rather than needing a manual grant per toolset.
// Doesn't apply to manually-created CLI users (`manage-users -- add`),
// which still default to no toolsets unless --toolsets is passed.
export const DEFAULT_NEW_USER_TOOLSETS: readonly Toolset[] = ["meals", "todos", "pooper"];
export type NotificationFrequency = "daily" | "weekly";
export type UserStatus = "pending" | "approved" | "denied";
// "human" accounts are the default — a person, who may eventually sign in via
// Google. "service" accounts (e.g. the `scheduler` system user that drives
// the notification cron, see Notifications in CLAUDE.md) are bots: created
// manually, authenticate only with a static API key forever, and never go
// through Google OAuth — see the guard in setGoogleEmailForLinking below.
export type AccountType = "human" | "service";
export const ACCOUNT_TYPES: readonly AccountType[] = ["human", "service"];

export interface McpUser {
  id: number;
  username: string;
  name: string | null;
  role: Role;
  account_type: AccountType;
  is_active: boolean;
  toolsets: Toolset[];
  notification_topic: string | null;
  notification_frequency: NotificationFrequency | null;
  created_at: string;
  last_used_at: string | null;
}

// Separate from McpUser (the session-identity shape) — this is what the
// admin approval site needs to see, including Google-signup-only fields
// that a normal session never looks at.
export interface AdminUserRow {
  id: number;
  username: string;
  name: string | null;
  role: Role;
  account_type: AccountType;
  is_active: boolean;
  status: UserStatus;
  google_sub: string | null;
  google_email: string | null;
  toolsets: Toolset[];
  created_at: string;
  last_used_at: string | null;
}

const USER_COLUMNS = sql`
  id, username, name, role, account_type, is_active, toolsets,
  notification_topic, notification_frequency, created_at, last_used_at
`;

const ADMIN_USER_COLUMNS = sql`
  id, username, name, role, account_type, is_active, status, google_sub, google_email, toolsets,
  created_at, last_used_at
`;

export async function ensureUsersTable(): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id            SERIAL PRIMARY KEY,
      username      TEXT NOT NULL UNIQUE,
      api_key_hash  TEXT UNIQUE,
      role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
      is_active     BOOLEAN NOT NULL DEFAULT true,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_used_at  TIMESTAMPTZ
    )
  `;
  // Added after the table already existed in production — ADD COLUMN IF NOT
  // EXISTS is safe to run on every startup unlike most ALTERs. New rows get
  // '{}' from this default; any one-time backfill for pre-existing rows is a
  // manual data migration, not something to bake into a repeatable bootstrap
  // (see sql/003_tasks.sql and CLAUDE.md).
  await sql`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS toolsets TEXT[] NOT NULL DEFAULT '{}'
  `;
  // notification_topic persists once generated, even if frequency is later
  // turned off — pausing shouldn't force re-subscribing in the ntfy app.
  await sql`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_topic TEXT
  `;
  await sql`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_frequency TEXT
      CHECK (notification_frequency IN ('daily', 'weekly'))
  `;
  // Google-OAuth signup support. status defaults to 'approved' so every
  // pre-existing (manually-created) row is grandfathered in automatically —
  // unlike the toolsets backfill, this needs no separate hand-run UPDATE,
  // since a column DEFAULT applies to existing rows as part of the ADD
  // COLUMN itself. New Google signups explicitly INSERT 'pending',
  // overriding the default. DROP COLUMN NOT NULL is a no-op (safe to rerun)
  // once the column is already nullable.
  await sql`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved'
      CHECK (status IN ('pending', 'approved', 'denied'))
  `;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT UNIQUE`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS google_email TEXT`;
  await sql`ALTER TABLE users ALTER COLUMN api_key_hash DROP NOT NULL`;
  // Distinguishes a person (who may eventually link Google) from a bot like
  // `scheduler` (manual API key forever, never meant to go through Google
  // OAuth at all). DEFAULT 'human' grandfathers every existing row the same
  // way `status` did — no hand-run backfill needed.
  await sql`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS account_type TEXT NOT NULL DEFAULT 'human'
      CHECK (account_type IN ('human', 'service'))
  `;
  // Google's display name (if their account has one), purely informational —
  // `username` is still the stable identifier used everywhere else and is
  // never derived from or overwritten by this. Null for manual/service
  // accounts and for a pre-approved row that hasn't signed in yet.
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS name TEXT`;
}

function hashKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export function generateApiKey(): string {
  return randomBytes(32).toString("hex");
}

// Upsert: creates the user if new, or rotates their key (and resets
// role/active/toolsets/account_type) if the username already exists. Lets
// management tooling stay idempotent.
export async function createUser(
  username: string,
  role: Role = "user",
  toolsets: Toolset[] = [],
  accountType: AccountType = "human"
): Promise<{ user: McpUser; apiKey: string }> {
  const apiKey = generateApiKey();
  const apiKeyHash = hashKey(apiKey);
  const [user] = await sql<McpUser[]>`
    INSERT INTO users (username, api_key_hash, role, toolsets, account_type)
    VALUES (${username}, ${apiKeyHash}, ${role}, ${toolsets}, ${accountType})
    ON CONFLICT (username) DO UPDATE
      SET api_key_hash = EXCLUDED.api_key_hash,
          role = EXCLUDED.role,
          toolsets = EXCLUDED.toolsets,
          account_type = EXCLUDED.account_type,
          is_active = true
    RETURNING ${USER_COLUMNS}
  `;
  return { user, apiKey };
}

export async function rotateApiKey(username: string): Promise<string> {
  const apiKey = generateApiKey();
  const apiKeyHash = hashKey(apiKey);
  const result = await sql`
    UPDATE users SET api_key_hash = ${apiKeyHash}
    WHERE username = ${username}
    RETURNING id
  `;
  if (result.length === 0) throw new Error(`User '${username}' not found`);
  return apiKey;
}

export async function setActive(username: string, isActive: boolean): Promise<void> {
  const result = await sql`
    UPDATE users SET is_active = ${isActive}
    WHERE username = ${username}
    RETURNING id
  `;
  if (result.length === 0) throw new Error(`User '${username}' not found`);
}

export async function setRole(username: string, role: Role): Promise<void> {
  const result = await sql`
    UPDATE users SET role = ${role}
    WHERE username = ${username}
    RETURNING id
  `;
  if (result.length === 0) throw new Error(`User '${username}' not found`);
}

export async function setAccountType(username: string, accountType: AccountType): Promise<void> {
  const result = await sql`
    UPDATE users SET account_type = ${accountType}
    WHERE username = ${username}
    RETURNING id
  `;
  if (result.length === 0) throw new Error(`User '${username}' not found`);
}

export async function grantToolset(username: string, toolset: Toolset): Promise<void> {
  const result = await sql`
    UPDATE users
    SET toolsets = CASE
      WHEN ${toolset} = ANY(toolsets) THEN toolsets
      ELSE array_append(toolsets, ${toolset})
    END
    WHERE username = ${username}
    RETURNING id
  `;
  if (result.length === 0) throw new Error(`User '${username}' not found`);
}

export async function revokeToolset(username: string, toolset: Toolset): Promise<void> {
  const result = await sql`
    UPDATE users SET toolsets = array_remove(toolsets, ${toolset})
    WHERE username = ${username}
    RETURNING id
  `;
  if (result.length === 0) throw new Error(`User '${username}' not found`);
}

// Sets the topic once; callers should only call this when notification_topic
// is currently null (see set_task_notifications in tools/notifications.ts) —
// it's meant to be generated once and kept forever, not overwritten casually.
export async function setNotificationTopic(username: string, topic: string): Promise<void> {
  const result = await sql`
    UPDATE users SET notification_topic = ${topic}
    WHERE username = ${username}
    RETURNING id
  `;
  if (result.length === 0) throw new Error(`User '${username}' not found`);
}

export async function setNotificationFrequency(
  username: string,
  frequency: NotificationFrequency | null
): Promise<void> {
  const result = await sql`
    UPDATE users SET notification_frequency = ${frequency}
    WHERE username = ${username}
    RETURNING id
  `;
  if (result.length === 0) throw new Error(`User '${username}' not found`);
}

export async function removeUser(username: string): Promise<void> {
  const result = await sql`DELETE FROM users WHERE username = ${username} RETURNING id`;
  if (result.length === 0) throw new Error(`User '${username}' not found`);
}

export async function listUsers(): Promise<McpUser[]> {
  return await sql<McpUser[]>`
    SELECT ${USER_COLUMNS} FROM users ORDER BY username
  `;
}

// For the scheduled notification job — everyone actively subscribed at a given cadence.
export async function listUsersByNotificationFrequency(
  frequency: NotificationFrequency
): Promise<McpUser[]> {
  return await sql<McpUser[]>`
    SELECT ${USER_COLUMNS} FROM users
    WHERE notification_frequency = ${frequency}
      AND notification_topic IS NOT NULL
      AND is_active = true
  `;
}

export async function getUserByUsername(username: string): Promise<McpUser | null> {
  const [user] = await sql<McpUser[]>`
    SELECT ${USER_COLUMNS} FROM users WHERE username = ${username}
  `;
  return user ?? null;
}

// Verifies the key and stamps last_used_at in a single round trip.
export async function findUserByApiKey(rawKey: string): Promise<McpUser | null> {
  const apiKeyHash = hashKey(rawKey);
  const [user] = await sql<McpUser[]>`
    UPDATE users
    SET last_used_at = now()
    WHERE api_key_hash = ${apiKeyHash} AND is_active = true AND status = 'approved'
    RETURNING ${USER_COLUMNS}
  `;
  return user ?? null;
}

async function generateUniqueUsername(email: string): Promise<string> {
  const base = email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9_-]/g, "") || "user";
  let candidate = base;
  let suffix = 1;
  while (await getUserByUsername(candidate)) {
    candidate = `${base}${++suffix}`;
  }
  return candidate;
}

// Resolution order for a Google sign-in: (1) already linked by google_sub,
// use as-is; (2) matches an existing row's google_email that was pre-set via
// the `link` CLI command but never signed in before — link it now, keeping
// that row's existing role/status/toolsets untouched (this is the bootstrap
// path: it's how an existing manually-created admin account becomes usable
// via Google login without first needing an admin to approve it); (3)
// otherwise, a brand-new pending signup.
export async function findOrCreateGoogleUser(profile: {
  sub: string;
  email: string;
  name?: string;
}): Promise<AdminUserRow> {
  // name is refreshed from Google on every sign-in (people do rename
  // themselves on Google) via COALESCE, so a missing name in one response
  // doesn't blank out one already on file.
  const [bySub] = await sql<AdminUserRow[]>`
    UPDATE users SET name = COALESCE(${profile.name ?? null}, name)
    WHERE google_sub = ${profile.sub}
    RETURNING ${ADMIN_USER_COLUMNS}
  `;
  if (bySub) return bySub;

  const [linked] = await sql<AdminUserRow[]>`
    UPDATE users SET google_sub = ${profile.sub}, google_email = ${profile.email},
      name = COALESCE(${profile.name ?? null}, name)
    WHERE google_email = ${profile.email} AND google_sub IS NULL
    RETURNING ${ADMIN_USER_COLUMNS}
  `;
  if (linked) return linked;

  const username = await generateUniqueUsername(profile.email);
  const [created] = await sql<AdminUserRow[]>`
    INSERT INTO users (username, name, api_key_hash, role, toolsets, status, google_sub, google_email)
    VALUES (${username}, ${profile.name ?? null}, NULL, 'user', ${DEFAULT_NEW_USER_TOOLSETS}, 'pending', ${profile.sub}, ${profile.email})
    RETURNING ${ADMIN_USER_COLUMNS}
  `;
  return created;
}

export async function setUserStatus(id: number, status: UserStatus): Promise<void> {
  const result = await sql`UPDATE users SET status = ${status} WHERE id = ${id} RETURNING id`;
  if (result.length === 0) throw new Error(`User id ${id} not found`);
}

export async function setUserStatusByUsername(username: string, status: UserStatus): Promise<void> {
  const result = await sql`
    UPDATE users SET status = ${status} WHERE username = ${username} RETURNING id
  `;
  if (result.length === 0) throw new Error(`User '${username}' not found`);
}

// Same as setUserStatus, but matched by username OR the Google email the
// account signed up with (whichever an admin tool-call is more likely to
// have on hand), and returns the full row for the LLM to show back.
export async function setUserStatusByIdentifier(
  identifier: string,
  status: UserStatus
): Promise<AdminUserRow> {
  const [row] = await sql<AdminUserRow[]>`
    UPDATE users SET status = ${status}
    WHERE username = ${identifier} OR google_email = ${identifier}
    RETURNING ${ADMIN_USER_COLUMNS}
  `;
  if (!row) throw new Error(`No user found matching '${identifier}'`);
  return row;
}

// Lets an admin fast-track someone by email before they've ever connected:
// if a row already exists for that google_email (pre-registered earlier,
// or already linked from a prior sign-in), its status/role/toolsets are
// updated in place; otherwise a brand-new row is created outright approved
// (or pre-denied). Either way, the person's *first* Google sign-in will
// link to this exact row (see findOrCreateGoogleUser) instead of creating a
// fresh pending one. Anyone an admin does NOT pre-register this way still
// goes through the normal self-signup-then-pending-approval flow.
export async function upsertPreapprovedUser(input: {
  email: string;
  status: UserStatus;
  role: Role;
  toolsets: Toolset[];
}): Promise<AdminUserRow> {
  const [existing] = await sql<AdminUserRow[]>`
    SELECT ${ADMIN_USER_COLUMNS} FROM users WHERE google_email = ${input.email}
  `;
  if (existing) {
    const [updated] = await sql<AdminUserRow[]>`
      UPDATE users SET status = ${input.status}, role = ${input.role}, toolsets = ${input.toolsets}
      WHERE id = ${existing.id}
      RETURNING ${ADMIN_USER_COLUMNS}
    `;
    return updated;
  }
  const username = await generateUniqueUsername(input.email);
  const [created] = await sql<AdminUserRow[]>`
    INSERT INTO users (username, api_key_hash, role, toolsets, status, google_email)
    VALUES (${username}, NULL, ${input.role}, ${input.toolsets}, ${input.status}, ${input.email})
    RETURNING ${ADMIN_USER_COLUMNS}
  `;
  return created;
}

// Pre-registers the email an existing (typically manually-created) user will
// sign into Google with, so their first Google login links to this row
// instead of creating a brand-new pending one. Required bootstrap step for
// the very first admin, since otherwise no admin would exist yet to approve
// that first Google-created pending row. Restricted to account_type = 'human'
// — a service account (e.g. `scheduler`) has no person behind it to ever
// complete a Google sign-in, so linking one would just be a dead end.
export async function setGoogleEmailForLinking(username: string, email: string): Promise<void> {
  const result = await sql`
    UPDATE users SET google_email = ${email}
    WHERE username = ${username} AND google_sub IS NULL AND account_type = 'human'
    RETURNING id
  `;
  if (result.length === 0) {
    throw new Error(
      `User '${username}' not found, already linked to a Google account, or is a service account (which can't use Google sign-in)`
    );
  }
}

// All users for the admin approval site (or an admin tool call), pending
// ones first unless filtered to a single status.
export async function listJoinRequests(status?: UserStatus): Promise<AdminUserRow[]> {
  if (status) {
    return await sql<AdminUserRow[]>`
      SELECT ${ADMIN_USER_COLUMNS} FROM users WHERE status = ${status} ORDER BY created_at DESC
    `;
  }
  return await sql<AdminUserRow[]>`
    SELECT ${ADMIN_USER_COLUMNS} FROM users
    ORDER BY (status = 'pending') DESC, created_at DESC
  `;
}
