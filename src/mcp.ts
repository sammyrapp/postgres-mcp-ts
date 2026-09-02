import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { postgresTools } from "./tools/postgres.js";
import { createMealTools } from "./tools/meals.js";
import type { McpUser } from "./users.js";

export function createMcpServer(caller: McpUser): McpServer {
  const server = new McpServer({
    name: "postgres-mcp-ts",
    version: "1.0.0",
  });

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

  // Raw SQL access is admin-only — not just rejected but not even
  // registered for non-admins, so it never shows up in their tools/list.
  if (caller.role === "admin") {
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

  return server;
}
