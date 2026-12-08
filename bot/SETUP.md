# Lootwyn auto-delivery — full setup (your own PC first)

Everything below runs on **your own computer**. No rented server yet — the
whole point is that it works 100% on your PC with zero errors first. Moving
it to a rented PC that never turns off is one short section at the very end,
and nothing changes when you do.

You do these steps once. After that: a buyer pays, the site queues the order,
the robot does the in-game trade, the buyer's page updates live, the review
email goes out. You watch.

No programming knowledge needed. If a step doesn't work, stop and message —
don't guess past it.

## What you need before starting

1. Your **own PC** (Windows), on and awake while you want deliveries to run.
2. Your **Potassium** license and its installer.
3. A **Roblox account to be the bot**. Use an account that doesn't hold items
   you'd cry about — the bot account does the trading, so it carries the stock
   that's currently for sale, nothing more. Keep the rest of your items on
   other accounts that never bot.

## 1 · Get the files onto your PC

Open a browser, go to the lootwyn GitHub repo, press **Code → Download ZIP**,
open the zip, and drag the `bot` folder to `C:\bots`.

Install **Node.js** from nodejs.org (the LTS button). That's the engine that
runs the delivery program.

## 2 · Roblox

1. Install Roblox, log in as the bot account, open any game once to finish setup.
2. Open Murder Mystery 2 → servers tab → **Create private server** (it's free)
   → copy the share link (`https://www.roblox.com/share?code=…&type=Server`).
3. Keep Roblox closed for now.

## 3 · Potassium

1. Install Potassium and log in with your license.
2. In Potassium's settings find the **auto-execute folder** (a folder on disk).
3. Copy `C:\bots\bot\lw-driver.lua` into that folder. Every Roblox client that
   opens will now quietly run the Lootwyn driver — nothing to click in game.

## 4 · The website

On the site: sign in with the admin account → footer → **Deliveries** →
**Add a bot**. Label it anything, put the bot's Roblox username, and copy the
token it shows — it's shown **once**.

## 5 · bot.config.json

Open `C:\bots\bot`, copy `bot.config.example.json` to `bot.config.json`, open
it with Notepad, and fill:

- `site` — leave as is
- `token` — paste the token from step 4
- `serverLink` — paste the private-server link from step 2
- `driver` — change `"assisted"` to `"potassium"`
- `listen` — leave `8765`

## 6 · Run it

1. Open Roblox, log in as the bot account, join **your own private server**,
   and leave the game running there. That's the bot's home.
2. Open a Command Prompt in `C:\bots\bot` and run: `node bot.mjs`
3. You should see `Connected as <bot name>` and, after a moment, the daemon
   saying the game client found it. Leave both running.

## 7 · First test

On the site: Deliveries → make a **test order** with a second Roblox account
you own. Open the claim page, join the bot's server. The bot should find you
and start the trade.

## 8 · Teach it the MM2 trade (one time, ~20 minutes)

the in-game script doesn't know MM2's exact trade buttons yet — every Roblox
game names them differently. Finding them out is a one-time job, and the
script records them **for you** — that's what "the logger" is.

Where the lines appear: **inside Potassium, not the Command Prompt.** Potassium
has its own output window — usually at the bottom of the executor or a tab
called **Console** or **Output**. That's where `print()` from a script shows
up. The Command Prompt running `node bot.mjs` stays quiet during this.

The steps:

1. Start everything like step 6 (bot running, game open, Potassium attached).
2. From your second Roblox account, do **one completely normal trade by hand**
   to the bot account — send the trade request, put an item in, accept it.
   Exactly like you always trade, nothing special.
3. Look at Potassium's console. While you did that, the script printed lines
   like:
   `[send] ReplicatedStorage.TradeUI.TradeRemote FireServer("request", "Bob")`
4. **Copy all the lines that appeared and send them to me in chat.** I'll fill
   them into the script and push the update — you don't have to touch any code.
   (If you'd rather do it yourself: they go into the five `-- FILL:` blocks in
   PART 3 of `lw-driver.lua`, then set `READY = true` at the top.)
5. Restart Roblox and redo step 7 — this time nobody touches anything.

If nothing printed, MM2's trade remote isn't named "trade" — tell me, we
change one search word in the logger section and try again.

## 9 · Start on boot (optional on your PC)

This only matters so far: your PC restarts and the bot comes back by itself.
Skip it while testing. When you want it:

1. Press Start, type **Task Scheduler**, Create Basic Task **"bot"**:
   - Trigger: *When the computer starts*
   - Action: start a program → `node.exe`, arguments `bot.mjs`,
     start in `C:\bots\bot`
2. A second task **"watchdog"**, same trigger:
   - Action: `powershell.exe`,
     arguments `-ExecutionPolicy Bypass -File C:\bots\bot\watchdog.ps1`
3. The watchdog checks every minute: if Roblox closed, it reopens it into
   your private server. The first time it does this, the browser page may
   need one **Join** click — after that it just works.

Also worth knowing: Settings → System → Power → set the PC to **never sleep**
while you want it delivering.

## Running several bots on one PC

Potassium can run several Roblox clients at once. For each extra bot account:

1. Copy `C:\bots\bot` to `C:\bots\bot2`, `bot3`, …
2. Log that account into its own Roblox client (Potassium multi-instance).
3. On the site, add another bot and put its new token in the new folder's
   `bot.config.json`.
4. Give each folder its own `listen` port: `8765`, `8766`, `8767`… The drivers
   find each other automatically.

## Buying stock from BHOPP automatically

The other half of the pipeline — buying from BHOPP when the site doesn't have
stock — lives in `sourcer/` with its own README. It needs one 10-minute
recording session from you (you buy one cheap item while the browser's
recording tool watches). See `sourcer/README.md` when you're ready.

## Moving to a rented PC later (only after it all works)

When it runs on your PC with zero errors and you're tired of leaving it on:

1. Rent a **Windows VPS** — a PC in a datacenter that never turns off.
   Contabo or Hetzner, 4–8 GB RAM, ~$20–40/month, choose Windows Server.
2. Do steps 1–9 on it. Same files, same config, same everything.
3. Turn on the two scheduled tasks from step 9 — on a rented PC they're
   required, not optional, because it restarts itself sometimes.
4. Your own PC can then be off. The site is always on anyway (Cloudflare),
   and when even the VPS is down, orders don't rot: they pause and auto-refund
   at their deadline, so nobody waits forever and nobody loses money.

## If something breaks

- **Orders say the bot client isn't responding** — Roblox is closed or
  disconnected. Reopen it into the private server; orders resume on their own.
- **Trades stopped working after an MM2 update** — the game changed its trade
  calls. Redo step 8: one hand trade with the logger on, send me the lines.
- **An order shows "Needs a person"** — it failed 3 times and is held for
  you. Check the Deliveries page, deliver or refund it, and the queue keeps
  flowing.
