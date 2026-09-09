import { z } from "zod";
import { sql } from "../db.js";
import { getUserByUsername, type McpUser } from "../users.js";

const CATEGORIES = ["home", "car", "health", "finance", "personal", "work", "misc"] as const;

function toText(data: unknown): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export async function ensureTasksTable(): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS tasks (
      id                  SERIAL PRIMARY KEY,
      user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name                TEXT NOT NULL,
      description         TEXT,
      notes               TEXT,
      category            TEXT NOT NULL DEFAULT 'misc'
                          CHECK (category IN ('home', 'car', 'health', 'finance', 'personal', 'work', 'misc')),
      subcategory         TEXT,
      due_date            DATE,
      recurrence_interval INTERVAL,
      completed           BOOLEAN NOT NULL DEFAULT false,
      completed_at        TIMESTAMPTZ,
      last_completed_at   TIMESTAMPTZ,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at          TIMESTAMPTZ
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS tasks_user_id_due_date_idx ON tasks (user_id, due_date)
  `;
}

// Resolves which user_id a call should operate on: the caller's own id,
// unless the caller is an admin and passed as_user, in which case that
// target user's id (rejecting an unknown username). Same pattern as meals.ts.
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

export function createTaskTools(caller: McpUser) {
  const isAdmin = caller.role === "admin";
  const scopeNote = isAdmin ? " Always recorded for you, unless you specify as_user." : " Always recorded for you.";
  const ownershipNote = isAdmin ? " You must own it, unless you specify as_user." : " You must own it.";

  return {
    add_task: {
      description: `Create a new task/todo item.${scopeNote}`,
      schema: {
        name: z.string().min(1).describe("Short required task title, e.g. 'Change HVAC filter'"),
        description: z.string().optional().describe("What needs to happen"),
        notes: z
          .string()
          .optional()
          .describe("Freeform additional detail — can be added to over time as things develop"),
        category: z.enum(CATEGORIES).default("misc"),
        subcategory: z
          .string()
          .optional()
          .describe("Free-text subcategory for more specificity, e.g. 'oil change' under category car"),
        due_date: z.string().optional().describe("Due date (YYYY-MM-DD), if any"),
        recurrence_interval: z
          .string()
          .optional()
          .describe(
            "If this task repeats, how often, as a plain interval like '1 month', '2 weeks', '3 days'," +
              " '1 year'. Omit entirely for a one-time task."
          ),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: {
        name: string;
        description?: string;
        notes?: string;
        category: (typeof CATEGORIES)[number];
        subcategory?: string;
        due_date?: string;
        recurrence_interval?: string;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const [row] = await sql`
          INSERT INTO tasks
            (user_id, name, description, notes, category, subcategory, due_date, recurrence_interval)
          VALUES (
            ${userId}, ${args.name}, ${args.description ?? null}, ${args.notes ?? null},
            ${args.category}, ${args.subcategory ?? null}, ${args.due_date ?? null}::date,
            ${args.recurrence_interval ?? null}::interval
          )
          RETURNING *
        `;
        return toText(row);
      },
    },

    update_task: {
      description:
        `Update fields on an existing task, including marking it completed.${ownershipNote} Marking a` +
        ` recurring task (one with a recurrence_interval) completed rolls its due_date forward by that` +
        ` interval and leaves it not-completed, rather than staying completed — it represents the` +
        ` ongoing series, not a single occurrence. last_completed_at in the response always shows` +
        ` when it was most recently finished, even after a rollover resets completed_at to null.`,
      schema: {
        id: z.number().int().describe("ID of the task to update"),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        notes: z.string().optional(),
        category: z.enum(CATEGORIES).optional(),
        subcategory: z.string().optional(),
        due_date: z.string().optional().describe("YYYY-MM-DD"),
        recurrence_interval: z.string().optional().describe("e.g. '1 month', '2 weeks'; set to '' to clear"),
        completed: z.boolean().optional().describe("Mark done (true) or not done (false)"),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: {
        id: number;
        name?: string;
        description?: string;
        notes?: string;
        category?: (typeof CATEGORIES)[number];
        subcategory?: string;
        due_date?: string;
        recurrence_interval?: string;
        completed?: boolean;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const completing = args.completed === true;
        const uncompleting = args.completed === false;
        const [row] = await sql`
          UPDATE tasks SET
            name = COALESCE(${args.name ?? null}, name),
            description = COALESCE(${args.description ?? null}, description),
            notes = COALESCE(${args.notes ?? null}, notes),
            category = COALESCE(${args.category ?? null}, category),
            subcategory = COALESCE(${args.subcategory ?? null}, subcategory),
            recurrence_interval = COALESCE(
              ${args.recurrence_interval === "" ? null : args.recurrence_interval ?? null}::interval,
              CASE WHEN ${args.recurrence_interval === ""} THEN NULL ELSE recurrence_interval END
            ),
            due_date = CASE
              WHEN ${completing} AND recurrence_interval IS NOT NULL
                THEN (COALESCE(${args.due_date ?? null}::date, due_date) + recurrence_interval)::date
              ELSE COALESCE(${args.due_date ?? null}::date, due_date)
            END,
            completed = CASE
              WHEN ${completing} THEN (recurrence_interval IS NULL)
              WHEN ${uncompleting} THEN false
              ELSE completed
            END,
            -- "currently completed since" — null again once a recurring task
            -- rolls forward, since it's no longer in a completed state
            completed_at = CASE
              WHEN ${completing} THEN (CASE WHEN recurrence_interval IS NULL THEN now() ELSE NULL END)
              WHEN ${uncompleting} THEN NULL
              ELSE completed_at
            END,
            -- history of the most recent completion, ever — never cleared by
            -- a rollover or by later un-completing, unlike completed_at above
            last_completed_at = CASE
              WHEN ${completing} THEN now()
              ELSE last_completed_at
            END,
            updated_at = now()
          WHERE id = ${args.id} AND user_id = ${userId}
          RETURNING *
        `;
        if (!row) return toText({ error: `Task ${args.id} not found` });
        return toText(row);
      },
    },

    delete_task: {
      description: `Delete a single task.${ownershipNote} One at a time — no bulk delete.`,
      schema: {
        id: z.number().int().describe("ID of the task to delete"),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: { id: number; as_user?: string }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const [row] = await sql`
          DELETE FROM tasks WHERE id = ${args.id} AND user_id = ${userId} RETURNING id
        `;
        if (!row) return toText({ error: `Task ${args.id} not found` });
        return toText({ deleted: row.id });
      },
    },

    list_tasks: {
      description:
        `List tasks.${ownershipNote.replace("You must own it", "Only your own tasks are listed")} Defaults` +
        ` to incomplete tasks only — pass includeCompleted to also see finished ones. Filter by category` +
        ` and/or due date (dueBefore for overdue/upcoming checks, dueAfter, or dueDate for a single day).`,
      schema: {
        category: z.enum(CATEGORIES).optional(),
        includeCompleted: z.boolean().default(false),
        dueDate: z.string().optional().describe("Single due date (YYYY-MM-DD)"),
        dueBefore: z.string().optional().describe("Only tasks due on or before this date (YYYY-MM-DD)"),
        dueAfter: z.string().optional().describe("Only tasks due on or after this date (YYYY-MM-DD)"),
        limit: z.number().int().min(1).max(500).default(100),
        ...(isAdmin ? { as_user: asUserField } : {}),
      },
      handler: async (args: {
        category?: (typeof CATEGORIES)[number];
        includeCompleted: boolean;
        dueDate?: string;
        dueBefore?: string;
        dueAfter?: string;
        limit: number;
        as_user?: string;
      }) => {
        const userId = await resolveTargetUserId(caller, isAdmin ? args.as_user : undefined);
        const before = args.dueDate ?? args.dueBefore ?? null;
        const after = args.dueDate ?? args.dueAfter ?? null;
        const rows = await sql`
          SELECT * FROM tasks
          WHERE user_id = ${userId}
            AND (${args.includeCompleted} OR completed = false)
            AND (${args.category ?? null}::text IS NULL OR category = ${args.category ?? null})
            AND (${before}::date IS NULL OR due_date <= ${before}::date)
            AND (${after}::date IS NULL OR due_date >= ${after}::date)
          ORDER BY due_date ASC NULLS LAST, created_at ASC
          LIMIT ${args.limit}
        `;
        return toText(rows);
      },
    },
  };
}
