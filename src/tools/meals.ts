import { z } from "zod";
import { sql } from "../db.js";
import { getUserByUsername, type McpUser } from "../users.js";

const MEAL_TYPES = ["breakfast", "lunch", "dinner", "snack", "drink", "misc"] as const;

function toText(data: unknown): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export async function ensureMealLogsTable(): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS meal_logs (
      id            SERIAL PRIMARY KEY,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      meal_type     TEXT NOT NULL DEFAULT 'misc'
                    CHECK (meal_type IN ('breakfast', 'lunch', 'dinner', 'snack', 'drink', 'misc')),
      description   TEXT NOT NULL,
      notes         TEXT,
      calories      INTEGER NOT NULL CHECK (calories >= 0),
      protein_g     NUMERIC(6, 1) CHECK (protein_g >= 0),
      carbs_g       NUMERIC(6, 1) CHECK (carbs_g >= 0),
      fat_g         NUMERIC(6, 1) CHECK (fat_g >= 0),
      logged_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at    TIMESTAMPTZ
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS meal_logs_user_id_logged_at_idx ON meal_logs (user_id, logged_at)
  `;
}

// Resolves which user_id a call should operate on: the caller's own id,
// unless the caller is an admin and passed as_user, in which case that
// target user's id (rejecting an unknown username).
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

export function createMealTools(caller: McpUser) {
  const isAdmin = caller.role === "admin";
  const scopeNote = isAdmin
    ? " Always recorded for you, unless you specify as_user."
    : " Always recorded for you.";
  const ownershipNote = isAdmin
    ? " You must own it, unless you specify as_user."
    : " You must own it.";

  return {
    log_meal: {
      description: `Log a meal or food/drink item with its calorie (kcal) and macro info.${scopeNote}`,
      schema: {
        description: z
          .string()
          .min(1)
          .describe("Short title for what was eaten/drunk, e.g. 'Grilled chicken salad'"),
        calories: z.number().int().min(0).describe("Estimated calories, in kcal"),
        meal_type: z.enum(MEAL_TYPES).default("misc").describe("Type of meal"),
        protein_g: z.number().min(0).optional().describe("Grams of protein, if known"),
        carbs_g: z.number().min(0).optional().describe("Grams of carbohydrates, if known"),
        fat_g: z.number().min(0).optional().describe("Grams of fat, if known"),
        notes: z.string().optional().describe("Additional free-form context about this meal"),
        logged_at: z
          .string()
          .datetime()
          .optional()
          .describe("ISO 8601 timestamp for when it was eaten; defaults to now"),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: {
        description: string;
        calories: number;
        meal_type: (typeof MEAL_TYPES)[number];
        protein_g?: number;
        carbs_g?: number;
        fat_g?: number;
        notes?: string;
        logged_at?: string;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const [row] = await sql`
          INSERT INTO meal_logs
            (user_id, meal_type, description, notes, calories, protein_g, carbs_g, fat_g, logged_at)
          VALUES (
            ${userId}, ${args.meal_type}, ${args.description}, ${args.notes ?? null},
            ${args.calories}, ${args.protein_g ?? null}, ${args.carbs_g ?? null}, ${args.fat_g ?? null},
            ${args.logged_at ?? sql`now()`}
          )
          RETURNING *
        `;
        return toText(row);
      },
    },

    update_meal: {
      description: `Update fields on an existing meal log entry.${ownershipNote}`,
      schema: {
        id: z.number().int().describe("ID of the meal log entry to update"),
        description: z.string().min(1).optional(),
        calories: z.number().int().min(0).optional().describe("Calories, in kcal"),
        meal_type: z.enum(MEAL_TYPES).optional(),
        protein_g: z.number().min(0).optional(),
        carbs_g: z.number().min(0).optional(),
        fat_g: z.number().min(0).optional(),
        notes: z.string().optional(),
        logged_at: z.string().datetime().optional(),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: {
        id: number;
        description?: string;
        calories?: number;
        meal_type?: (typeof MEAL_TYPES)[number];
        protein_g?: number;
        carbs_g?: number;
        fat_g?: number;
        notes?: string;
        logged_at?: string;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const [row] = await sql`
          UPDATE meal_logs SET
            description = COALESCE(${args.description ?? null}, description),
            calories = COALESCE(${args.calories ?? null}, calories),
            meal_type = COALESCE(${args.meal_type ?? null}, meal_type),
            protein_g = COALESCE(${args.protein_g ?? null}, protein_g),
            carbs_g = COALESCE(${args.carbs_g ?? null}, carbs_g),
            fat_g = COALESCE(${args.fat_g ?? null}, fat_g),
            notes = COALESCE(${args.notes ?? null}, notes),
            logged_at = COALESCE(${args.logged_at ?? null}, logged_at),
            updated_at = now()
          WHERE id = ${args.id} AND user_id = ${userId}
          RETURNING *
        `;
        if (!row) return toText({ error: `Meal log ${args.id} not found` });
        return toText(row);
      },
    },

    delete_meal: {
      description: `Delete a single meal log entry.${ownershipNote} One at a time — no bulk delete.`,
      schema: {
        id: z.number().int().describe("ID of the meal log entry to delete"),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: { id: number; as_user?: string }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const [row] = await sql`
          DELETE FROM meal_logs WHERE id = ${args.id} AND user_id = ${userId} RETURNING id
        `;
        if (!row) return toText({ error: `Meal log ${args.id} not found` });
        return toText({ deleted: row.id });
      },
    },

    list_meals: {
      description: `List meal log entries.${ownershipNote.replace("You must own it", "Only your own entries are listed")} Optionally filtered by a single date, a date range, and/or meal type.`,
      schema: {
        date: z.string().optional().describe("Single date (YYYY-MM-DD) to filter to just that day"),
        startDate: z.string().optional().describe("Start of date range (YYYY-MM-DD), inclusive"),
        endDate: z.string().optional().describe("End of date range (YYYY-MM-DD), inclusive"),
        mealType: z.enum(MEAL_TYPES).optional(),
        limit: z.number().int().min(1).max(500).default(100),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: {
        date?: string;
        startDate?: string;
        endDate?: string;
        mealType?: (typeof MEAL_TYPES)[number];
        limit: number;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const start = args.date ?? args.startDate ?? null;
        const end = args.date ?? args.endDate ?? null;
        const rows = await sql`
          SELECT * FROM meal_logs
          WHERE user_id = ${userId}
            AND (${start}::date IS NULL OR logged_at::date >= ${start}::date)
            AND (${end}::date IS NULL OR logged_at::date <= ${end}::date)
            AND (${args.mealType ?? null}::text IS NULL OR meal_type = ${args.mealType ?? null})
          ORDER BY logged_at DESC
          LIMIT ${args.limit}
        `;
        return toText(rows);
      },
    },

    get_meal_summary: {
      description:
        `Totals and averages (calories in kcal, macros in grams) for a date or date range, optionally broken` +
        ` down by day. Use this instead of list_meals + manual summing whenever the user asks about totals,` +
        ` "how many calories today/this week," or similar.${ownershipNote.replace("You must own it", "Only your own entries are counted")}`,
      schema: {
        date: z.string().optional().describe("Single date (YYYY-MM-DD) to summarize"),
        startDate: z.string().optional().describe("Start of date range (YYYY-MM-DD), inclusive"),
        endDate: z.string().optional().describe("End of date range (YYYY-MM-DD), inclusive"),
        mealType: z.enum(MEAL_TYPES).optional(),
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
        mealType?: (typeof MEAL_TYPES)[number];
        byDay: boolean;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const start = args.date ?? args.startDate ?? null;
        const end = args.date ?? args.endDate ?? null;
        const mealType = args.mealType ?? null;

        if (args.byDay) {
          const rows = await sql`
            SELECT
              logged_at::date AS day,
              count(*) AS entries,
              sum(calories) AS total_calories,
              round(avg(calories)) AS avg_calories,
              sum(protein_g) AS total_protein_g,
              sum(carbs_g) AS total_carbs_g,
              sum(fat_g) AS total_fat_g
            FROM meal_logs
            WHERE user_id = ${userId}
              AND (${start}::date IS NULL OR logged_at::date >= ${start}::date)
              AND (${end}::date IS NULL OR logged_at::date <= ${end}::date)
              AND (${mealType}::text IS NULL OR meal_type = ${mealType})
            GROUP BY day
            ORDER BY day DESC
          `;
          return toText(rows);
        }

        const [row] = await sql`
          SELECT
            count(*) AS entries,
            sum(calories) AS total_calories,
            round(avg(calories)) AS avg_calories,
            sum(protein_g) AS total_protein_g,
            sum(carbs_g) AS total_carbs_g,
            sum(fat_g) AS total_fat_g
          FROM meal_logs
          WHERE user_id = ${userId}
            AND (${start}::date IS NULL OR logged_at::date >= ${start}::date)
            AND (${end}::date IS NULL OR logged_at::date <= ${end}::date)
            AND (${mealType}::text IS NULL OR meal_type = ${mealType})
        `;
        return toText(row);
      },
    },
  };
}
