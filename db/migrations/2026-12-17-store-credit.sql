-- Store credit: one balance per account. Refunds and cancellations land here; sellers' earnings land here.
CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, amount REAL NOT NULL, kind TEXT NOT NULL, ref TEXT, note TEXT, created INTEGER NOT NULL, avail INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, created);
CREATE TABLE IF NOT EXISTS withdrawals (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, amount REAL NOT NULL, method TEXT NOT NULL, dest TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'requested', note TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);
