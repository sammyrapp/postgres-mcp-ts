-- Push-notification subscription fields on users, for task due-date digests
-- via ntfy.sh. Also created automatically at startup (ensureUsersTable() in
-- src/users.ts) since ADD COLUMN IF NOT EXISTS is safe to rerun.
--
-- notification_topic is generated once (see generateNotificationTopic in
-- src/tools/notifications.ts) and persists even when notification_frequency
-- is cleared — turning notifications off pauses sending, it doesn't discard
-- the ntfy subscription, so re-enabling later needs no re-subscribing.
ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_topic TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_frequency TEXT
  CHECK (notification_frequency IN ('daily', 'weekly'));
