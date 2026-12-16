CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pass_hash TEXT, pass_salt TEXT, role TEXT NOT NULL DEFAULT 'buyer', created INTEGER NOT NULL, google_id TEXT UNIQUE, discord_id TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS seller_apps (user_id TEXT PRIMARY KEY, shop_name TEXT NOT NULL, games TEXT NOT NULL, experience TEXT, other_sites TEXT, country TEXT, status TEXT NOT NULL DEFAULT 'pending', note TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, n INTEGER NOT NULL, reset INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, user_id TEXT, email TEXT NOT NULL, items TEXT NOT NULL, total REAL NOT NULL, status TEXT NOT NULL, roblox_user TEXT, method TEXT, bot_id TEXT, attempts INTEGER NOT NULL DEFAULT 0, note TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, test INTEGER NOT NULL DEFAULT 0, claim_token TEXT UNIQUE);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status, created);
CREATE TABLE IF NOT EXISTS order_events (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, t INTEGER NOT NULL, status TEXT, who TEXT, msg TEXT);
CREATE INDEX IF NOT EXISTS order_events_o ON order_events(order_id, t);
CREATE TABLE IF NOT EXISTS bots (id TEXT PRIMARY KEY, label TEXT NOT NULL, roblox_user TEXT NOT NULL, roblox_id TEXT, token_hash TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'offline', current_order TEXT, server_link TEXT, last_seen INTEGER, delivered INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, test INTEGER NOT NULL DEFAULT 0, owner_id TEXT);
CREATE TABLE IF NOT EXISTS bot_stock (bot_id TEXT NOT NULL, item TEXT NOT NULL, name TEXT NOT NULL, qty INTEGER NOT NULL, PRIMARY KEY(bot_id, item));
CREATE TABLE IF NOT EXISTS bot_log (id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id TEXT, t INTEGER NOT NULL, kind TEXT, msg TEXT);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL, by TEXT);
CREATE TABLE IF NOT EXISTS seller_profile (user_id TEXT PRIMARY KEY, mode TEXT NOT NULL DEFAULT 'manual', live INTEGER NOT NULL DEFAULT 0, step INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS seller_accounts (user_id TEXT NOT NULL, roblox_user TEXT NOT NULL, roblox_id TEXT, bot_id TEXT, created INTEGER NOT NULL, PRIMARY KEY(user_id, roblox_user));
CREATE TABLE IF NOT EXISTS seller_stock (user_id TEXT NOT NULL, account TEXT NOT NULL, item TEXT NOT NULL, name TEXT NOT NULL, qty INTEGER NOT NULL, price REAL, updated INTEGER NOT NULL, PRIMARY KEY(user_id, account, item));
-- bots.owner_id: NULL = a House bot; otherwise the seller who owns it (2026-12-16-bot-owner.sql)
