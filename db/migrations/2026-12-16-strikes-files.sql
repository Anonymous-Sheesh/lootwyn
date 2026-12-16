-- Suspension ladder (1 day, 3 days, 1 week, 1 month, 6 months, 1 year, permanent) and picture attachments in support chats
CREATE TABLE IF NOT EXISTS strikes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, level INTEGER NOT NULL, reason TEXT NOT NULL, held REAL, release_at INTEGER, until INTEGER, by TEXT, created INTEGER NOT NULL, lifted INTEGER);
CREATE INDEX IF NOT EXISTS strikes_user ON strikes(user_id, created);
CREATE TABLE IF NOT EXISTS ticket_files (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id TEXT NOT NULL, mime TEXT NOT NULL, name TEXT, size INTEGER, data TEXT NOT NULL, t INTEGER NOT NULL);
ALTER TABLE ticket_msgs ADD COLUMN file_id INTEGER;
