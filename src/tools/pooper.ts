import { z } from "zod";
import { sql } from "../db.js";
import { getUserByUsername, type McpUser } from "../users.js";

const VOLUMES = ["small", "medium", "large"] as const;

function toText(data: unknown): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export async function ensureBowelLogsTable(): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS bowel_logs (
      id                SERIAL PRIMARY KEY,
      user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      logged_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
      bristol_type      INTEGER CHECK (bristol_type BETWEEN 1 AND 7),
      density_scale     INTEGER CHECK (density_scale BETWEEN 1 AND 10),
      pain_scale        INTEGER CHECK (pain_scale BETWEEN 1 AND 10),
      difficulty_scale  INTEGER CHECK (difficulty_scale BETWEEN 1 AND 10),
      viscosity_scale   INTEGER CHECK (viscosity_scale BETWEEN 1 AND 10),
      color             TEXT,
      blood_present     BOOLEAN NOT NULL DEFAULT false,
      volume            TEXT DEFAULT 'medium' CHECK (volume IN ('small', 'medium', 'large')),
      notes             TEXT,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at        TIMESTAMPTZ
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS bowel_logs_user_id_logged_at_idx ON bowel_logs (user_id, logged_at)
  `;
}

// Same pattern as meals.ts/tasks.ts.
async function resolveTargetUserId(caller: McpUser, asUser: string | undefined): Promise<number> {
  if (!asUser) return caller.id;
  const target = await getUserByUsername(asUser);
  if (!target) throw new Error(`User '${asUser}' not found`);
  return target.id;
}

const asUserField = z
  .string()
  .optional()
  .describe("Act on behalf of this username instead of yourself (admin only)");

export function createPooperTools(caller: McpUser) {
  const isAdmin = caller.role === "admin";
  const scopeNote = isAdmin
    ? " Always recorded for you, unless you specify as_user."
    : " Always recorded for you.";
  const ownershipNote = isAdmin
    ? " You must own it, unless you specify as_user."
    : " You must own it.";

  return {
    log_bowel_movement: {
      description:
        `Log a bowel movement for Peter's Pooper Plotter, with optional medical details.${scopeNote}` +
        ` All scale fields are optional — only fill in what the user actually reports.`,
      schema: {
        logged_at: z
          .string()
          .datetime()
          .optional()
          .describe("ISO 8601 timestamp for when it happened; defaults to now"),
        bristol_type: z
          .number()
          .int()
          .min(1)
          .max(7)
          .optional()
          .describe(
            "Bristol Stool Scale, 1-7: 1 = separate hard lumps (severe constipation), 4 = smooth" +
              " soft sausage (ideal), 7 = entirely liquid, no solid pieces (severe diarrhea)."
          ),
        density_scale: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe("Density, 1-10: 1 = very loose/watery, 10 = very hard/dense."),
        pain_scale: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe("Pain during the movement, 1-10: 1 = no pain, 10 = severe pain."),
        difficulty_scale: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe(
            "Difficulty/straining to pass it, 1-10: 1 = effortless, 10 = extreme straining."
          ),
        viscosity_scale: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe("Viscosity, 1-10: 1 = very thin/liquid, 10 = very thick/sticky."),
        color: z.string().optional().describe("Color, e.g. brown, green, yellow, black, red"),
        blood_present: z
          .boolean()
          .optional()
          .describe("Whether any blood was visibly present — flag this clearly if so"),
        volume: z.enum(VOLUMES).default("medium").describe("Approximate volume/size"),
        notes: z.string().optional().describe("Any other medically-relevant free-form notes"),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: {
        logged_at?: string;
        bristol_type?: number;
        density_scale?: number;
        pain_scale?: number;
        difficulty_scale?: number;
        viscosity_scale?: number;
        color?: string;
        blood_present?: boolean;
        volume: (typeof VOLUMES)[number];
        notes?: string;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const [row] = await sql`
          INSERT INTO bowel_logs
            (user_id, logged_at, bristol_type, density_scale, pain_scale, difficulty_scale,
             viscosity_scale, color, blood_present, volume, notes)
          VALUES (
            ${userId}, ${args.logged_at ?? sql`now()`}, ${args.bristol_type ?? null},
            ${args.density_scale ?? null}, ${args.pain_scale ?? null}, ${args.difficulty_scale ?? null},
            ${args.viscosity_scale ?? null}, ${args.color ?? null}, ${args.blood_present ?? false},
            ${args.volume}, ${args.notes ?? null}
          )
          RETURNING *
        `;
        return toText(row);
      },
    },

    update_bowel_movement: {
      description: `Update fields on an existing bowel movement log entry.${ownershipNote}`,
      schema: {
        id: z.number().int().describe("ID of the bowel log entry to update"),
        logged_at: z.string().datetime().optional(),
        bristol_type: z.number().int().min(1).max(7).optional(),
        density_scale: z.number().int().min(1).max(10).optional(),
        pain_scale: z.number().int().min(1).max(10).optional(),
        difficulty_scale: z.number().int().min(1).max(10).optional(),
        viscosity_scale: z.number().int().min(1).max(10).optional(),
        color: z.string().optional(),
        blood_present: z.boolean().optional(),
        volume: z.enum(VOLUMES).optional(),
        notes: z.string().optional(),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: {
        id: number;
        logged_at?: string;
        bristol_type?: number;
        density_scale?: number;
        pain_scale?: number;
        difficulty_scale?: number;
        viscosity_scale?: number;
        color?: string;
        blood_present?: boolean;
        volume?: (typeof VOLUMES)[number];
        notes?: string;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const [row] = await sql`
          UPDATE bowel_logs SET
            logged_at = COALESCE(${args.logged_at ?? null}, logged_at),
            bristol_type = COALESCE(${args.bristol_type ?? null}, bristol_type),
            density_scale = COALESCE(${args.density_scale ?? null}, density_scale),
            pain_scale = COALESCE(${args.pain_scale ?? null}, pain_scale),
            difficulty_scale = COALESCE(${args.difficulty_scale ?? null}, difficulty_scale),
            viscosity_scale = COALESCE(${args.viscosity_scale ?? null}, viscosity_scale),
            color = COALESCE(${args.color ?? null}, color),
            blood_present = COALESCE(${args.blood_present ?? null}, blood_present),
            volume = COALESCE(${args.volume ?? null}, volume),
            notes = COALESCE(${args.notes ?? null}, notes),
            updated_at = now()
          WHERE id = ${args.id} AND user_id = ${userId}
          RETURNING *
        `;
        if (!row) return toText({ error: `Bowel log ${args.id} not found` });
        return toText(row);
      },
    },

    delete_bowel_movement: {
      description: `Delete a single bowel movement log entry.${ownershipNote} One at a time — no bulk delete.`,
      schema: {
        id: z.number().int().describe("ID of the bowel log entry to delete"),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: { id: number; as_user?: string }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const [row] = await sql`
          DELETE FROM bowel_logs WHERE id = ${args.id} AND user_id = ${userId} RETURNING id
        `;
        if (!row) return toText({ error: `Bowel log ${args.id} not found` });
        return toText({ deleted: row.id });
      },
    },

    list_bowel_movements: {
      description: `List bowel movement log entries.${ownershipNote.replace("You must own it", "Only your own entries are listed")} Optionally filtered by a single date or a date range.`,
      schema: {
        date: z.string().optional().describe("Single date (YYYY-MM-DD) to filter to just that day"),
        startDate: z.string().optional().describe("Start of date range (YYYY-MM-DD), inclusive"),
        endDate: z.string().optional().describe("End of date range (YYYY-MM-DD), inclusive"),
        limit: z.number().int().min(1).max(500).default(100),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: {
        date?: string;
        startDate?: string;
        endDate?: string;
        limit: number;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const start = args.date ?? args.startDate ?? null;
        const end = args.date ?? args.endDate ?? null;
        const rows = await sql`
          SELECT * FROM bowel_logs
          WHERE user_id = ${userId}
            AND (${start}::date IS NULL OR logged_at::date >= ${start}::date)
            AND (${end}::date IS NULL OR logged_at::date <= ${end}::date)
          ORDER BY logged_at DESC
          LIMIT ${args.limit}
        `;
        return toText(rows);
      },
    },

    get_bowel_summary: {
      description:
        `Averages (density, pain, difficulty, viscosity, Bristol type) and counts (entries, entries with` +
        ` blood present) for a date or date range, optionally broken down by day. Use this instead of` +
        ` list_bowel_movements + manual averaging whenever the user asks about trends over` +
        ` time.${ownershipNote.replace("You must own it", "Only your own entries are counted")}`,
      schema: {
        date: z.string().optional().describe("Single date (YYYY-MM-DD) to summarize"),
        startDate: z.string().optional().describe("Start of date range (YYYY-MM-DD), inclusive"),
        endDate: z.string().optional().describe("End of date range (YYYY-MM-DD), inclusive"),
        byDay: z
          .boolean()
          .default(false)
          .describe("Return one summary row per day in the range instead of one grand total"),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: {
        date?: string;
        startDate?: string;
        endDate?: string;
        byDay: boolean;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const start = args.date ?? args.startDate ?? null;
        const end = args.date ?? args.endDate ?? null;

        if (args.byDay) {
          const rows = await sql`
            SELECT
              logged_at::date AS day,
              count(*) AS entries,
              count(*) FILTER (WHERE blood_present) AS entries_with_blood,
              round(avg(bristol_type), 1) AS avg_bristol_type,
              round(avg(density_scale), 1) AS avg_density,
              round(avg(pain_scale), 1) AS avg_pain,
              round(avg(difficulty_scale), 1) AS avg_difficulty,
              round(avg(viscosity_scale), 1) AS avg_viscosity
            FROM bowel_logs
            WHERE user_id = ${userId}
              AND (${start}::date IS NULL OR logged_at::date >= ${start}::date)
              AND (${end}::date IS NULL OR logged_at::date <= ${end}::date)
            GROUP BY day
            ORDER BY day DESC
          `;
          return toText(rows);
        }

        const [row] = await sql`
          SELECT
            count(*) AS entries,
            count(*) FILTER (WHERE blood_present) AS entries_with_blood,
            round(avg(bristol_type), 1) AS avg_bristol_type,
            round(avg(density_scale), 1) AS avg_density,
            round(avg(pain_scale), 1) AS avg_pain,
            round(avg(difficulty_scale), 1) AS avg_difficulty,
            round(avg(viscosity_scale), 1) AS avg_viscosity
          FROM bowel_logs
          WHERE user_id = ${userId}
            AND (${start}::date IS NULL OR logged_at::date >= ${start}::date)
            AND (${end}::date IS NULL OR logged_at::date <= ${end}::date)
        `;
        return toText(row);
      },
    },
  };
}
