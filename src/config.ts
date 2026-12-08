import { z } from "zod";

const schema = z.object({
  // DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  DATABASE_ENGINE: z.string().min(1).default("postgresql"),
  DATABASE_HOST: z.string().default("localhost"),
  DATABASE_PORT: z.coerce.number().int().default(5432),
  DATABASE_USER: z.string().min(1, "DATABASE_USER is required"),
  DATABASE_PASSWORD: z.string().min(1, "DATABASE_PASSWORD is required"),
  DATABASE_NAME: z.string().min(1, "DATABASE_NAME is required"),
  DATABASE_SSL_PARAMS: z.string().optional(),
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default("0.0.0.0"),
  ROW_LIMIT: z.coerce.number().int().min(1).max(10000).default(20),
  // Google OAuth (signup via Google + the admin approval site) — see
  // CLAUDE.md "Google Signup & Admin Approval" for how to create these in
  // GCP Console. Optional, not required: everything else (manual API keys,
  // all the domain tools) works fine without them — only the OAuth-specific
  // routes/pages return a clear "not configured" error until these are set.
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  // Absolute base URL this server is reachable at, e.g. https://mcp.rappahines.com
  // — used to build absolute OAuth redirect/callback URLs and the
  // .well-known metadata issuer, since those can't be relative.
  PUBLIC_BASE_URL: z.string().url("PUBLIC_BASE_URL must be an absolute URL").optional(),
});

const result = schema.safeParse(process.env);

if (!result.success) {
  console.error("❌ Invalid configuration:");
  for (const [field, errors] of Object.entries(
    result.error.flatten().fieldErrors
  )) {
    console.error(`  ${field}: ${errors?.join(", ")}`);
  }
  process.exit(1);
}

export const config = result.data;
