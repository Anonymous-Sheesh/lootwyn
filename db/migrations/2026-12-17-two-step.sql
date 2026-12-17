-- 2-step verification (authenticator app codes)
ALTER TABLE users ADD COLUMN totp_secret TEXT;
ALTER TABLE users ADD COLUMN totp_pending TEXT;
ALTER TABLE users ADD COLUMN totp_last INTEGER;
ALTER TABLE users ADD COLUMN totp_codes TEXT;
CREATE TABLE IF NOT EXISTS mfa_tickets (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL, back TEXT, tries INTEGER NOT NULL DEFAULT 0);
