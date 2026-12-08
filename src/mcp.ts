import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { postgresTools } from "./tools/postgres.js";
import { adminTools } from "./tools/admin.js";
import { createMealTools } from "./tools/meals.js";
import { createTaskTools } from "./tools/tasks.js";
import { createNotificationTools } from "./tools/notifications.js";
import { createPooperTools } from "./tools/pooper.js";
import { listJoinRequests, type McpUser } from "./users.js";
import { config } from "./config.js";

function buildInstructions(caller: McpUser, pendingJoinRequests: number): string {
  const isAdmin = caller.role === "admin";
  const hasMeals = caller.toolsets.includes("meals");
  const hasTodos = caller.toolsets.includes("todos");
  const hasPooper = caller.toolsets.includes("pooper");
  const lines = ["This server exposes a personal PostgreSQL database. What's available to you:"];

  if (hasMeals) {
    lines.push(
      "",
      "Meal logging tools (log_meal, update_meal, delete_meal, list_meals, get_meal_summary): a" +
        " personal calorie/macro tracker backed by the meal_logs table. Every call is automatically" +
        " scoped to the calling user — never ask for or pass a user identifier, it's already known" +
        " from the connection's API key.",
      "   - meal_type is one of breakfast, lunch, dinner, snack, drink, or misc (defaults to misc).",
      "   - calories (kcal) is required; protein_g/carbs_g/fat_g are optional since a good estimate" +
        " isn't always available — ask the user for more detail on the food item only if it would" +
        " meaningfully improve the calorie/macro estimate, don't require it.",
      "   - description is a short required title (e.g. 'Grilled chicken salad'); notes is optional" +
        " free text for anything that doesn't fit in the title.",
      "   - logged_at defaults to now if omitted — set it explicitly when the user describes eating" +
        " something in the past (e.g. 'I had a sandwich a few hours ago').",
      "   - list_meals filters by date (single day), or startDate/endDate (range), and/or mealType;" +
        " omit all filters to get the most recent entries up to the limit.",
      "   - get_meal_summary returns totals/averages instead of raw rows — use it (not manual summing" +
        " over list_meals) whenever the user asks about totals, like \"how many calories today\" or" +
        " \"macros this week\". Set byDay for a per-day breakdown over a range.",
      "   - delete_meal removes exactly one entry by id — there's no bulk delete."
    );
  }

  if (hasTodos) {
    lines.push(
      "",
      "Task/todo tools (add_task, update_task, delete_task, list_tasks): a personal task tracker" +
        " backed by the tasks table. Every call is automatically scoped to the calling user — never" +
        " ask for or pass a user identifier.",
      "   - category is one of home, car, health, finance, personal, or work, or misc (default);" +
        " subcategory is free text for more specificity (e.g. 'oil change' under car).",
      "   - due_date is optional and date-only (no time of day).",
      "   - recurrence_interval (e.g. '1 month', '2 weeks') marks a task as recurring. Marking a" +
        " recurring task completed rolls due_date forward by that interval and leaves it not-completed" +
        " — it represents the ongoing series, not one occurrence. last_completed_at always shows when" +
        " it was last finished, even after such a rollover.",
      "   - list_tasks defaults to incomplete tasks only; pass includeCompleted for finished ones too." +
        " Use dueBefore (with today's date) to check what's overdue.",
      "   - set_task_notifications/get_notification_settings: push-notification digests of due tasks" +
        " via ntfy.sh (daily or weekly), sent to whatever device the user subscribes."
    );
    if (!caller.notification_topic) {
      lines.push(
        "   - This user has never been asked about task notifications. If it comes up naturally" +
          " (e.g. while adding or reviewing tasks), mention the option once and ask if they'd like a" +
          " daily or weekly reminder digest. Whatever they decide — yes, no, or they just don't engage" +
          " with it — call set_task_notifications once with their answer (use 'off' for no/no response)" +
          " so this is recorded and never brought up again unprompted. It's easy for them to turn on" +
          " later just by asking, so treating quiet disinterest as 'off' for now is low-stakes."
      );
    }
  }

  if (hasPooper) {
    lines.push(
      "",
      "Peter's Pooper Plotter tools (log_bowel_movement, update_bowel_movement, delete_bowel_movement," +
        " list_bowel_movements, get_bowel_summary): a personal bowel movement tracker backed by the" +
        " bowel_logs table. Every call is automatically scoped to the calling user — never ask for or" +
        " pass a user identifier.",
      "   - All medical/scale fields are optional — only record what the user actually reports, don't" +
        " ask them to fill in every field.",
      "   - bristol_type is the standard 1-7 Bristol Stool Scale (1 = hard lumps, 4 = ideal, 7 = liquid)." +
        " density_scale, pain_scale, difficulty_scale, and viscosity_scale are each a custom 1-10 scale" +
        " (1 = low/easy/thin, 10 = high/severe/thick) — see each field's own description for exact meaning.",
      "   - Flag blood_present clearly whenever the user mentions blood.",
      "   - get_bowel_summary returns averages/counts instead of raw rows — use it (not manual averaging" +
        " over list_bowel_movements) whenever the user asks about trends over time. Set byDay for a" +
        " per-day breakdown over a range.",
      "   - delete_bowel_movement removes exactly one entry by id — there's no bulk delete."
    );
  }

  if (isAdmin) {
    lines.push(
      "",
      "Schema/data tools (list_schemas, list_tables, describe_table, query): general database access," +
        " admin-only. Use list_tables and describe_table to explore the schema before writing raw SQL" +
        " with query.",
      "",
      "User-approval tools (list_join_requests, set_user_approval, add_preapproved_user): manage Google" +
        " signups without needing the admin web site. New Google signups land as 'pending' and can't" +
        " connect until approved; set_user_approval flips a user between pending/approved/denied anytime." +
        " add_preapproved_user fast-tracks someone by email before they've ever connected, so their first" +
        " sign-in just works."
    );
    if (pendingJoinRequests > 0) {
      lines.push(
        "",
        `There ${pendingJoinRequests === 1 ? "is" : "are"} currently ${pendingJoinRequests} pending join` +
          ` request${pendingJoinRequests === 1 ? "" : "s"} awaiting approval. Mention this up front, before` +
          " the user asks, and offer to list and/or approve/deny them with list_join_requests/set_user_approval."
      );
    }
    if (hasMeals || hasTodos || hasPooper) {
      lines.push(
        "",
        "As an admin, the tools above accept an optional as_user parameter to act on another username's" +
          " data instead of your own. Only use it when explicitly asked to look at or change someone" +
          " else's data."
      );
    }
  }

  if (!hasMeals && !hasTodos && !hasPooper && !isAdmin) {
    lines.push(
      "",
      "Nothing is currently enabled for this account — ask an admin to grant access to a toolset."
    );
  }

  return lines.join("\n");
}

export async function createMcpServer(caller: McpUser): Promise<McpServer> {
  const isAdmin = caller.role === "admin";
  // Only admins get the proactive pending-join-requests nudge — no need for
  // every session to pay for this query.
  const pendingJoinRequests = isAdmin ? (await listJoinRequests("pending")).length : 0;
  const server = new McpServer(
    {
      name: "Sam MCP",
      title: "Sam MCP",
      version: "1.0.0",
      // Only valid as an absolute URL, so this is omitted entirely when
      // PUBLIC_BASE_URL isn't configured (same optional-config pattern as
      // the Google OAuth routes) rather than pointing at a relative path.
      ...(config.PUBLIC_BASE_URL
        ? {
            icons: [
              {
                src: `${config.PUBLIC_BASE_URL}/favicon.svg`,
                mimeType: "image/svg+xml",
                sizes: ["any"],
              },
            ],
          }
        : {}),
    },
    { instructions: buildInstructions(caller, pendingJoinRequests) }
  );

  // Raw schema/SQL access is admin-only — not just rejected but not even
  // registered for non-admins, so it never shows up in their tools/list.
  if (isAdmin) {
    server.registerTool(
      "list_schemas",
      {
        description: postgresTools.list_schemas.description,
        inputSchema: postgresTools.list_schemas.schema,
      },
      async () => await postgresTools.list_schemas.handler()
    );

    server.registerTool(
      "list_tables",
      {
        description: postgresTools.list_tables.description,
        inputSchema: postgresTools.list_tables.schema,
      },
      async (args) => await postgresTools.list_tables.handler(args)
    );

    server.registerTool(
      "describe_table",
      {
        description: postgresTools.describe_table.description,
        inputSchema: postgresTools.describe_table.schema,
      },
      async (args) => await postgresTools.describe_table.handler(args)
    );

    server.registerTool(
      "query",
      {
        description: postgresTools.query.description,
        inputSchema: postgresTools.query.schema,
      },
      async (args) => await postgresTools.query.handler(args)
    );

    server.registerTool(
      "list_join_requests",
      { description: adminTools.list_join_requests.description, inputSchema: adminTools.list_join_requests.schema },
      async (args) => await adminTools.list_join_requests.handler(args)
    );
    server.registerTool(
      "set_user_approval",
      { description: adminTools.set_user_approval.description, inputSchema: adminTools.set_user_approval.schema },
      async (args) => await adminTools.set_user_approval.handler(args)
    );
    server.registerTool(
      "add_preapproved_user",
      {
        description: adminTools.add_preapproved_user.description,
        inputSchema: adminTools.add_preapproved_user.schema,
      },
      async (args) => await adminTools.add_preapproved_user.handler(args)
    );
  }

  // Domain toolsets are opt-in per user (independent of admin/user role) —
  // registered only if explicitly granted, same "don't even show it" principle.
  if (caller.toolsets.includes("meals")) {
    const mealTools = createMealTools(caller);

    server.registerTool(
      "log_meal",
      { description: mealTools.log_meal.description, inputSchema: mealTools.log_meal.schema },
      async (args) => await mealTools.log_meal.handler(args)
    );
    server.registerTool(
      "update_meal",
      { description: mealTools.update_meal.description, inputSchema: mealTools.update_meal.schema },
      async (args) => await mealTools.update_meal.handler(args)
    );
    server.registerTool(
      "delete_meal",
      { description: mealTools.delete_meal.description, inputSchema: mealTools.delete_meal.schema },
      async (args) => await mealTools.delete_meal.handler(args)
    );
    server.registerTool(
      "list_meals",
      { description: mealTools.list_meals.description, inputSchema: mealTools.list_meals.schema },
      async (args) => await mealTools.list_meals.handler(args)
    );
    server.registerTool(
      "get_meal_summary",
      {
        description: mealTools.get_meal_summary.description,
        inputSchema: mealTools.get_meal_summary.schema,
      },
      async (args) => await mealTools.get_meal_summary.handler(args)
    );
  }

  if (caller.toolsets.includes("todos")) {
    const taskTools = createTaskTools(caller);

    server.registerTool(
      "add_task",
      { description: taskTools.add_task.description, inputSchema: taskTools.add_task.schema },
      async (args) => await taskTools.add_task.handler(args)
    );
    server.registerTool(
      "update_task",
      { description: taskTools.update_task.description, inputSchema: taskTools.update_task.schema },
      async (args) => await taskTools.update_task.handler(args)
    );
    server.registerTool(
      "delete_task",
      { description: taskTools.delete_task.description, inputSchema: taskTools.delete_task.schema },
      async (args) => await taskTools.delete_task.handler(args)
    );
    server.registerTool(
      "list_tasks",
      { description: taskTools.list_tasks.description, inputSchema: taskTools.list_tasks.schema },
      async (args) => await taskTools.list_tasks.handler(args)
    );

    const notificationTools = createNotificationTools(caller);

    server.registerTool(
      "set_task_notifications",
      {
        description: notificationTools.set_task_notifications.description,
        inputSchema: notificationTools.set_task_notifications.schema,
      },
      async (args) => await notificationTools.set_task_notifications.handler(args)
    );
    server.registerTool(
      "get_notification_settings",
      {
        description: notificationTools.get_notification_settings.description,
        inputSchema: notificationTools.get_notification_settings.schema,
      },
      async () => await notificationTools.get_notification_settings.handler()
    );
  }

  if (caller.toolsets.includes("pooper")) {
    const pooperTools = createPooperTools(caller);

    server.registerTool(
      "log_bowel_movement",
      {
        description: pooperTools.log_bowel_movement.description,
        inputSchema: pooperTools.log_bowel_movement.schema,
      },
      async (args) => await pooperTools.log_bowel_movement.handler(args)
    );
    server.registerTool(
      "update_bowel_movement",
      {
        description: pooperTools.update_bowel_movement.description,
        inputSchema: pooperTools.update_bowel_movement.schema,
      },
      async (args) => await pooperTools.update_bowel_movement.handler(args)
    );
    server.registerTool(
      "delete_bowel_movement",
      {
        description: pooperTools.delete_bowel_movement.description,
        inputSchema: pooperTools.delete_bowel_movement.schema,
      },
      async (args) => await pooperTools.delete_bowel_movement.handler(args)
    );
    server.registerTool(
      "list_bowel_movements",
      {
        description: pooperTools.list_bowel_movements.description,
        inputSchema: pooperTools.list_bowel_movements.schema,
      },
      async (args) => await pooperTools.list_bowel_movements.handler(args)
    );
    server.registerTool(
      "get_bowel_summary",
      {
        description: pooperTools.get_bowel_summary.description,
        inputSchema: pooperTools.get_bowel_summary.schema,
      },
      async (args) => await pooperTools.get_bowel_summary.handler(args)
    );
  }

  return server;
}
