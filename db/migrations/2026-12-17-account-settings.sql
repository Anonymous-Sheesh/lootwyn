-- Account settings: where you're signed in, and username change limit
ALTER TABLE sessions ADD COLUMN ua TEXT;
ALTER TABLE sessions ADD COLUMN country TEXT;
ALTER TABLE sessions ADD COLUMN seen INTEGER;
ALTER TABLE users ADD COLUMN name_changed INTEGER;
