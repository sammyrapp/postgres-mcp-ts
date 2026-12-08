import { randomBytes, createHash } from "node:crypto";
import { sql } from "./db.js";
import { config } from "./config.js";
import { findOrCreateGoogleUser, type AdminUserRow, type McpUser } from "./users.js";

const ACCESS_TOKEN_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days — no refresh tokens in v1,
// the MCP client just re-runs the authorize flow once this expires.

function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function base64UrlSha256(input: string): string {
  return createHash("sha256").update(input).digest("base64url");
}

// Thrown instead of a generic Error when GOOGLE_CLIENT_ID/SECRET/PUBLIC_BASE_URL
// aren't set — lets index.ts/admin.ts distinguish "not configured yet" from an
// actual bug and respond accordingly, rather than crashing.
export class GoogleNotConfiguredError extends Error {}

function assertDefined<T>(value: T, message: string): asserts value is NonNullable<T> {
  if (value === undefined || value === null) throw new GoogleNotConfiguredError(message);
}

export async function ensureOAuthTables(): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id     TEXT PRIMARY KEY,
      client_name   TEXT,
      redirect_uris TEXT[] NOT NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  // `code` doubles as the row's key and the authorization code eventually
  // handed back to the MCP client — the row is created at /authorize time
  // (before Google is even involved), then filled in with user_id/resolved
  // once the Google callback completes, then consumed exactly once at /token.
  await sql`
    CREATE TABLE IF NOT EXISTS oauth_auth_requests (
      code                  TEXT PRIMARY KEY,
      client_id             TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
      redirect_uri          TEXT NOT NULL,
      code_challenge        TEXT NOT NULL,
      code_challenge_method TEXT NOT NULL,
      state                 TEXT,
      google_state          TEXT NOT NULL UNIQUE,
      user_id               INTEGER REFERENCES users(id) ON DELETE CASCADE,
      resolved              BOOLEAN NOT NULL DEFAULT false,
      consumed              BOOLEAN NOT NULL DEFAULT false,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at            TIMESTAMPTZ NOT NULL
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS oauth_tokens (
      token_hash  TEXT PRIMARY KEY,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_id   TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at  TIMESTAMPTZ NOT NULL
    )
  `;
}

// --- Dynamic client registration (RFC 7591) — public clients only, no secret ---

export async function registerClient(input: {
  client_name?: string;
  redirect_uris: string[];
}): Promise<{ client_id: string; client_name: string | null; redirect_uris: string[] }> {
  if (!input.redirect_uris || input.redirect_uris.length === 0) {
    throw new Error("redirect_uris is required");
  }
  const clientId = randomToken(16);
  const [row] = await sql`
    INSERT INTO oauth_clients (client_id, client_name, redirect_uris)
    VALUES (${clientId}, ${input.client_name ?? null}, ${input.redirect_uris})
    RETURNING client_id, client_name, redirect_uris
  `;
  return row as { client_id: string; client_name: string | null; redirect_uris: string[] };
}

export async function getClient(
  clientId: string
): Promise<{ client_id: string; client_name: string | null; redirect_uris: string[] } | null> {
  const [row] = await sql`
    SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = ${clientId}
  `;
  return (row as { client_id: string; client_name: string | null; redirect_uris: string[] }) ?? null;
}

// --- The MCP client's /authorize → Google → /token dance ---

export async function createAuthRequest(input: {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  state?: string;
}): Promise<{ code: string; googleState: string }> {
  const code = randomToken();
  const googleState = randomToken();
  await sql`
    INSERT INTO oauth_auth_requests
      (code, client_id, redirect_uri, code_challenge, code_challenge_method, state, google_state, expires_at)
    VALUES (
      ${code}, ${input.client_id}, ${input.redirect_uri}, ${input.code_challenge},
      ${input.code_challenge_method}, ${input.state ?? null}, ${googleState},
      now() + interval '10 minutes'
    )
  `;
  return { code, googleState };
}

export function buildGoogleAuthUrl(state: string, redirectPath: string): string {
  assertDefined(config.GOOGLE_CLIENT_ID, "GOOGLE_CLIENT_ID is not configured on this server yet");
  assertDefined(config.PUBLIC_BASE_URL, "PUBLIC_BASE_URL is not configured on this server yet");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", config.GOOGLE_CLIENT_ID);
  url.searchParams.set("redirect_uri", `${config.PUBLIC_BASE_URL}${redirectPath}`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

export async function exchangeGoogleCode(
  googleCode: string,
  redirectPath: string
): Promise<{ access_token: string }> {
  assertDefined(config.GOOGLE_CLIENT_ID, "GOOGLE_CLIENT_ID is not configured on this server yet");
  assertDefined(config.GOOGLE_CLIENT_SECRET, "GOOGLE_CLIENT_SECRET is not configured on this server yet");
  assertDefined(config.PUBLIC_BASE_URL, "PUBLIC_BASE_URL is not configured on this server yet");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: googleCode,
      client_id: config.GOOGLE_CLIENT_ID,
      client_secret: config.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${config.PUBLIC_BASE_URL}${redirectPath}`,
      grant_type: "authorization_code",
    }),
  });
  if (!res.ok) throw new Error(`Google token exchange failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as { access_token: string };
}

export async function fetchGoogleProfile(
  googleAccessToken: string
): Promise<{ sub: string; email: string; name?: string }> {
  const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { authorization: `Bearer ${googleAccessToken}` },
  });
  if (!res.ok) throw new Error(`Google userinfo failed: ${res.status} ${await res.text()}`);
  const profile = (await res.json()) as { sub: string; email: string; name?: string };
  return { sub: profile.sub, email: profile.email, name: profile.name };
}

export interface ResolvedAuthRequest {
  code: string;
  client_id: string;
  redirect_uri: string;
  state: string | null;
  user: AdminUserRow;
}

export async function resolveAuthRequestFromGoogle(
  googleState: string,
  googleCode: string
): Promise<ResolvedAuthRequest> {
  const [authRequest] = await sql`
    SELECT * FROM oauth_auth_requests WHERE google_state = ${googleState}
  `;
  if (!authRequest) throw new Error("Unknown or expired authorization request");
  if (new Date(authRequest.expires_at as string) < new Date()) {
    throw new Error("Authorization request expired");
  }

  const googleTokens = await exchangeGoogleCode(googleCode, "/oauth/google/callback");
  const profile = await fetchGoogleProfile(googleTokens.access_token);
  const user = await findOrCreateGoogleUser(profile);

  await sql`
    UPDATE oauth_auth_requests SET user_id = ${user.id}, resolved = true
    WHERE code = ${authRequest.code as string}
  `;

  return {
    code: authRequest.code as string,
    client_id: authRequest.client_id as string,
    redirect_uri: authRequest.redirect_uri as string,
    state: (authRequest.state as string | null) ?? null,
    user,
  };
}

export async function exchangeCodeForToken(input: {
  code: string;
  redirect_uri: string;
  client_id: string;
  code_verifier: string;
}): Promise<{ access_token: string; expires_in: number }> {
  const [authRequest] = await sql`
    SELECT * FROM oauth_auth_requests WHERE code = ${input.code}
  `;
  if (!authRequest) throw new Error("invalid_grant");
  if (!authRequest.resolved || authRequest.consumed) throw new Error("invalid_grant");
  if (new Date(authRequest.expires_at as string) < new Date()) throw new Error("invalid_grant");
  if (authRequest.client_id !== input.client_id) throw new Error("invalid_grant");
  if (authRequest.redirect_uri !== input.redirect_uri) throw new Error("invalid_grant");
  if (authRequest.code_challenge_method !== "S256") throw new Error("invalid_grant");
  if (base64UrlSha256(input.code_verifier) !== authRequest.code_challenge) {
    throw new Error("invalid_grant");
  }
  if (!authRequest.user_id) throw new Error("invalid_grant");

  await sql`UPDATE oauth_auth_requests SET consumed = true WHERE code = ${input.code}`;

  const accessToken = randomToken();
  const tokenHash = hashToken(accessToken);
  await sql`
    INSERT INTO oauth_tokens (token_hash, user_id, client_id, expires_at)
    VALUES (${tokenHash}, ${authRequest.user_id as number}, ${authRequest.client_id as string}, now() + interval '90 days')
  `;

  return { access_token: accessToken, expires_in: ACCESS_TOKEN_TTL_SECONDS };
}

// Mirrors findUserByApiKey's shape/behavior in users.ts (same generic
// collapse-to-null on any failure — a revocation after the token was minted
// kills it on the very next request, with no "you were denied" leak here;
// that specific wording only ever appears at the /authorize redirect).
export async function findUserByAccessToken(rawToken: string): Promise<McpUser | null> {
  const tokenHash = hashToken(rawToken);
  const [user] = await sql<McpUser[]>`
    UPDATE users
    SET last_used_at = now()
    WHERE id = (
      SELECT user_id FROM oauth_tokens WHERE token_hash = ${tokenHash} AND expires_at > now()
    )
    AND is_active = true AND status = 'approved'
    RETURNING id, username, name, role, account_type, is_active, toolsets, notification_topic,
      notification_frequency, created_at, last_used_at
  `;
  return user ?? null;
}
