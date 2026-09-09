import { randomBytes } from "node:crypto";
import { z } from "zod";
import { sql } from "../db.js";
import {
  setNotificationTopic,
  setNotificationFrequency,
  listUsersByNotificationFrequency,
  getUserByUsername,
  type McpUser,
  type NotificationFrequency,
} from "../users.js";

const TOPIC_PREFIX = "rh-todos-";
const TOPIC_SUFFIX_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

function toText(data: unknown): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function generateNotificationTopic(): string {
  const bytes = randomBytes(6);
  let suffix = "";
  for (const b of bytes) suffix += TOPIC_SUFFIX_CHARS[b % TOPIC_SUFFIX_CHARS.length];
  return TOPIC_PREFIX + suffix;
}

function subscribeInstructions(topic: string): string {
  return (
    `Subscribe to topic: ${topic}\n\n` +
    `Option A — app: install ntfy (search "ntfy" on iOS/Android), open it, tap "+", ` +
    `and enter the topic name above.\n` +
    `Option B — no install: visit https://ntfy.sh/app in any browser, subscribe to the ` +
    `same topic name there, and allow notifications when prompted (works in the ` +
    `background on most platforms; revisit that page at least weekly to keep it active).`
  );
}

export function createNotificationTools(caller: McpUser) {
  return {
    set_task_notifications: {
      description:
        "Subscribe to (or change/turn off) push notification digests of tasks that need doing," +
        " delivered via ntfy.sh. Always applies to the calling user only — this is tied to a" +
        " specific device subscription, not something one user can set up for another.",
      schema: {
        frequency: z
          .enum(["daily", "weekly", "off"])
          .describe(
            "daily: tasks due today or overdue, sent once a day. weekly: tasks due in the next 7" +
              " days or overdue, sent once a week. off: pause sending (keeps your subscription for later)."
          ),
      },
      handler: async (args: { frequency: NotificationFrequency | "off" }) => {
        // Re-fetch rather than trust the caller snapshot captured at session
        // start — it's stale the moment this tool (or a prior call to it,
        // this same session) has already changed these fields.
        const current = await getUserByUsername(caller.username);
        let topic = current?.notification_topic ?? null;
        // Generate a topic on any first interaction with this tool, "off"
        // included — this is what lets buildInstructions() tell whether the
        // user has ever considered notifications at all (topic set) versus
        // never been asked (topic null), so Claude knows not to re-suggest
        // it to someone who already declined.
        if (!topic) {
          topic = generateNotificationTopic();
          await setNotificationTopic(caller.username, topic);
        }

        if (args.frequency === "off") {
          await setNotificationFrequency(caller.username, null);
          return toText({ frequency: "off", message: "Notifications paused." });
        }

        await setNotificationFrequency(caller.username, args.frequency);

        return toText({
          frequency: args.frequency,
          topic,
          instructions: subscribeInstructions(topic),
        });
      },
    },

    get_notification_settings: {
      description: "Show the calling user's current push-notification subscription settings.",
      schema: {},
      handler: async () => {
        const current = await getUserByUsername(caller.username);
        if (!current?.notification_topic) {
          return toText({
            frequency: null,
            message: "Not subscribed yet. Call set_task_notifications to get started.",
          });
        }
        return toText({
          frequency: current.notification_frequency,
          topic: current.notification_topic,
          instructions: subscribeInstructions(current.notification_topic),
        });
      },
    },
  };
}

interface DueTask {
  name: string;
  due_date: string;
  category: string;
}

async function getDueTasks(userId: number, frequency: NotificationFrequency): Promise<DueTask[]> {
  const horizon = frequency === "daily" ? sql`CURRENT_DATE` : sql`CURRENT_DATE + INTERVAL '7 days'`;
  return await sql<DueTask[]>`
    SELECT name, due_date, category FROM tasks
    WHERE user_id = ${userId}
      AND completed = false
      AND due_date IS NOT NULL
      AND due_date <= ${horizon}
    ORDER BY due_date ASC
    LIMIT 25
  `;
}

function formatMessage(tasks: DueTask[]): string {
  const today = new Date().toISOString().slice(0, 10);
  const lines = tasks.map((t) => {
    const overdue = t.due_date < today ? " (OVERDUE)" : "";
    return `- ${t.name} — due ${t.due_date}, ${t.category}${overdue}`;
  });
  return lines.join("\n");
}

async function pushToNtfy(topic: string, title: string, message: string): Promise<void> {
  const res = await fetch(`https://ntfy.sh/${topic}`, {
    method: "POST",
    headers: { Title: title, Priority: "default" },
    body: message,
  });
  if (!res.ok) {
    throw new Error(`ntfy push to '${topic}' failed: ${res.status} ${await res.text()}`);
  }
}

// Called by the scheduled /internal/check-task-notifications route — one run
// per cadence (daily/weekly), each triggered by its own Cloud Scheduler job.
export async function runNotificationCheck(
  frequency: NotificationFrequency
): Promise<{ checked: number; notified: number }> {
  const users = await listUsersByNotificationFrequency(frequency);
  let notified = 0;

  for (const user of users) {
    const tasks = await getDueTasks(user.id, frequency);
    if (tasks.length === 0) continue;

    const title = frequency === "daily" ? "Tasks due today" : "Tasks due this week";
    await pushToNtfy(user.notification_topic!, title, formatMessage(tasks));
    notified++;
  }

  return { checked: users.length, notified };
}
