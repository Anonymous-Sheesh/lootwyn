-- Support tickets: which side they're from (buyer or seller) and a private key so guests can keep chatting in the help window
ALTER TABLE tickets ADD COLUMN side TEXT;
ALTER TABLE tickets ADD COLUMN gkey TEXT;
