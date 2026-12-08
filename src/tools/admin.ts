import { z } from "zod";
import {
  TOOLSETS,
  DEFAULT_NEW_USER_TOOLSETS,
  listJoinRequests,
  setUserStatusByIdentifier,
  upsertPreapprovedUser,
  type Toolset,
} from "../users.js";

const STATUSES = ["pending", "approved", "denied"] as const;
const toolsetEnum = z.enum(TOOLSETS as [Toolset, ...Toolset[]]);

function toText(data: unknown): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

// Plain admin-only tools, not scoped to a calling user's own data (unlike
// meals/tasks/pooper) — these manage the users table itself, so there's no
// per-caller factory or as_user pattern here, just a static object like
// postgresTools.
export const adminTools = {
  list_join_requests: {
    description:
      "List user accounts and their Google-signup approval status (pending/approved/denied)." +
      " Omit status to see everyone, pending first. Admin-only.",
    schema: {
      status: z.enum(STATUSES).optional().describe("Filter to only this status"),
    },
    handler: async (args: { status?: (typeof STATUSES)[number] }) => {
      const rows = await listJoinRequests(args.status);
      return toText(rows);
    },
  },

  set_user_approval: {
    description:
      "Approve, deny, or reset to pending a user's access, by username or by the Google email they" +
      " signed up with. A denied user gets a clear denial error the next time they try to connect," +
      " instead of a generic failure. Always safe to flip back and forth later. Admin-only.",
    schema: {
      identifier: z.string().min(1).describe("Username or Google email identifying the account"),
      status: z.enum(STATUSES).describe("New approval status"),
    },
    handler: async (args: { identifier: string; status: (typeof STATUSES)[number] }) => {
      const row = await setUserStatusByIdentifier(args.identifier, args.status);
      return toText(row);
    },
  },

  add_preapproved_user: {
    description:
      "Pre-register someone by their Google email before they've ever connected, so their first Google" +
      " sign-in works immediately (status: approved) instead of landing in the pending queue — or" +
      " pre-mark someone denied ahead of time. Anyone NOT pre-registered this way still goes through the" +
      ` normal self-signup-then-admin-approval flow. Toolsets default to ${DEFAULT_NEW_USER_TOOLSETS.join(", ")}` +
      " if omitted, same as an ordinary approved signup. Admin-only.",
    schema: {
      email: z.string().email().describe("The Google account email they'll sign in with"),
      status: z.enum(STATUSES).default("approved"),
      role: z.enum(["user", "admin"]).default("user"),
      toolsets: z
        .array(toolsetEnum)
        .optional()
        .describe(`Toolsets to grant; defaults to ${DEFAULT_NEW_USER_TOOLSETS.join(", ")} if omitted`),
    },
    handler: async (args: {
      email: string;
      status: (typeof STATUSES)[number];
      role: "user" | "admin";
      toolsets?: Toolset[];
    }) => {
      const row = await upsertPreapprovedUser({
        email: args.email,
        status: args.status,
        role: args.role,
        toolsets: args.toolsets ?? [...DEFAULT_NEW_USER_TOOLSETS],
      });
      return toText(row);
    },
  },
};
