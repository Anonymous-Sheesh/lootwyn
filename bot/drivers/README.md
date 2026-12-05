# Drivers

A driver does the in-game part of one delivery. It exports `createDriver({ cfg, onPause })`, which returns
`{ deliver(order, report) }`. `deliver` must call `report('connecting'|'trading'|'delivered'|'failed', message)`
as it goes, and return when the order is finished (or throw — that reports `failed`).

`order` = `{ id, items: [{ k, n, q }], robloxUser, robloxId, method: 'server' | 'friend' }`

Only `assisted.mjs` ships: a person does the trade, the program does everything else. A fully automatic
driver would have to control the Roblox client itself, which Roblox's terms forbid for bots and which
breaks whenever MM2's trade UI changes — see the main README before adding one.
