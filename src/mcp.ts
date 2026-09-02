import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { postgresTools } from "./tools/postgres.js";
import { createMealTools } from "./tools/meals.js";
import type { McpUser } from "./users.js";

function buildInstructions(caller: McpUser): string {
  const isAdmin = caller.role === "admin";
  const lines = [
    "This server exposes a personal PostgreSQL database with two kinds of tools:",
    "",
    "1. Meal logging tools (log_meal, update_meal, delete_meal, list_meals, get_meal_summary):" +
      " a personal calorie/macro tracker backed by the meal_logs table. Every call is" +
      " automatically scoped to the calling user — never ask for or pass a user identifier," +
      " it's already known from the connection's API key.",
    "   - meal_type is one of breakfast, lunch, dinner, snack, drink, or misc (defaults to misc).",
    "   - calories (kcal) is required; protein_g/carbs_g/fat_g are optional since a good" +
      " estimate isn't always available — ask the user for more detail on the food item only" +
      " if it would meaningfully improve the calorie/macro estimate, don't require it.",
    "   - description is a short required title (e.g. 'Grilled chicken salad'); notes is" +
      " optional free text for anything that doesn't fit in the title.",
    "   - logged_at defaults to now if omitted — set it explicitly when the user describes" +
      " eating something in the past (e.g. 'I had a sandwich a few hours ago').",
    "   - list_meals filters by date (single day), or startDate/endDate (range), and/or" +
      " mealType; omit all filters to get the most recent entries up to the limit.",
    "   - get_meal_summary returns totals/averages instead of raw rows — use it (not manual" +
      " summing over list_meals) whenever the user asks about totals, like \"how many" +
      " calories today\" or \"macros this week\". Set byDay for a per-day breakdown over a range.",
    "   - delete_meal removes exactly one entry by id — there's no bulk delete.",
    "",
    isAdmin
      ? "2. Schema/data tools (list_schemas, list_tables, describe_table, query): general" +
        " database access, admin-only. Use list_tables and describe_table to explore the" +
        " schema before writing raw SQL with query."
      : "2. Raw database/schema access (list_schemas, list_tables, describe_table, query) is" +
        " admin-only and not available on this connection — the meal tools above are the" +
        " full extent of what's available to you.",
  ];
  if (isAdmin) {
    lines.push(
      "",
      "As an admin, the meal tools accept an optional as_user parameter to act on another" +
        " username's data instead of your own. Only use it when explicitly asked to look at" +
        " or change someone else's data."
    );
  }
  return lines.join("\n");
}

export function createMcpServer(caller: McpUser): McpServer {
  const isAdmin = caller.role === "admin";
  const server = new McpServer(
    {
      name: "postgres-mcp-ts",
      version: "1.0.0",
    },
    { instructions: buildInstructions(caller) }
  );

  // Raw schema/SQL access is admin-only — not just rejected but not even
  // registered for non-admins, so it never shows up in their tools/list.
  // Regular users' only legitimate use case here is meal logging.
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
  }

  const mealTools = createMealTools(caller);

  server.registerTool(
    "log_meal",
    {
      description: mealTools.log_meal.description,
      inputSchema: mealTools.log_meal.schema,
    },
    async (args) => await mealTools.log_meal.handler(args)
  );

  server.registerTool(
    "update_meal",
    {
      description: mealTools.update_meal.description,
      inputSchema: mealTools.update_meal.schema,
    },
    async (args) => await mealTools.update_meal.handler(args)
  );

  server.registerTool(
    "delete_meal",
    {
      description: mealTools.delete_meal.description,
      inputSchema: mealTools.delete_meal.schema,
    },
    async (args) => await mealTools.delete_meal.handler(args)
  );

  server.registerTool(
    "list_meals",
    {
      description: mealTools.list_meals.description,
      inputSchema: mealTools.list_meals.schema,
    },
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

  return server;
}
