# Drivers

A driver does the in-game part of one delivery. It exports `createDriver({ cfg, onPause })`, which returns
`{ deliver(order, report) }`. `deliver` must call `report('connecting'|'trading'|'delivered'|'failed', message)`
as it goes, and return when the order is finished (or throw — that reports `failed`).

`order` = `{ id, items: [{ k, n, q }], robloxUser, robloxId, method: 'server' | 'friend' }`

- **assisted.mjs** — a person does the trade, one key per step (J/T/D/F/P).
- **potassium.mjs** — fully automatic. The in-game half is `bot/lw-driver.lua`, run inside the Roblox
  client by Potassium (drop it in its auto-execute folder); it finds this daemon over localhost and does
  the trade itself. Full walkthrough: **bot/SETUP.md**. The driver may also receive a `setBot(name)`
  call — bot.mjs uses it after the first heartbeat to say which Roblox account this daemon serves.

Both drivers report the same states, so the queue, the buyer's claim page, retries and "Needs a person"
work identically. A driver that controls the game client itself runs against Roblox's terms for bots —
the account can be banned with its inventory, so the account it plays should only ever hold stock that
is currently for sale, never the whole vault.
