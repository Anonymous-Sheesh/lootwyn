-- Profile pictures and bios for everyone, and written reasons for suspensions
CREATE TABLE IF NOT EXISTS profiles (user_id TEXT PRIMARY KEY, bio TEXT, avatar TEXT, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS suspensions (user_id TEXT PRIMARY KEY, reason TEXT NOT NULL, held REAL, release_at INTEGER, by TEXT, created INTEGER NOT NULL);
