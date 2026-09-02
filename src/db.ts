import postgres from "postgres";
import { config } from "./config.js";

// Single shared connection pool for all sessions
const port = config.DATABASE_PORT ? `:${config.DATABASE_PORT}` : "";
const sslParams = config.DATABASE_SSL_PARAMS ? `?${config.DATABASE_SSL_PARAMS}` : "";
export const sql = postgres(`${config.DATABASE_ENGINE}://${config.DATABASE_USER}:${config.DATABASE_PASSWORD}@${config.DATABASE_HOST}${port}/${config.DATABASE_NAME}${sslParams}`, {
  max: 10,
  idle_timeout: 20,
  connect_timeout: 10,
  onnotice: () => {}, // e.g. "relation already exists, skipping" from CREATE TABLE IF NOT EXISTS — expected noise
  types: {
    // postgres.js returns NUMERIC as a string by default (avoids float precision
    // loss for arbitrary-precision values) — our NUMERIC columns are all small
    // fixed-point macros, so parse them back to real numbers for JSON output.
    numeric: {
      to: 1700,
      from: [1700],
      serialize: (x: number) => String(x),
      parse: (x: string) => parseFloat(x),
    },
    // Same story for BIGINT (count(*), sum() of an integer column) — postgres.js's
    // own opt-in fix returns a native BigInt, which JSON.stringify can't serialize
    // at all (and our tool responses are JSON.stringify'd). Our counts/sums never
    // approach 2^53, so a plain number is both safe and actually usable here.
    bigint: {
      to: 20,
      from: [20],
      serialize: (x: number) => String(x),
      parse: (x: string) => parseInt(x, 10),
    },
  },
});
