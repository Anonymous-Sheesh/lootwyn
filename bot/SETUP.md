# Lootwyn auto-delivery — full setup (Windows VPS)

This turns one rented Windows PC in a datacenter into your delivery robot. You
do these steps once. After that it runs 24/7: a buyer pays, the site queues the
order, the robot does the in-game trade, the buyer's page updates live, the
review email goes out. You watch the daily digest.

No programming knowledge needed. If a step doesn't work, stop and message —
don't guess past it.

## What you need before starting

1. A rented **Windows VPS** (a PC in a datacenter that never turns off).
   Contabo or Hetzner, 4–8 GB RAM, ~$20–40/month. Choose Windows Server.
2. Your **Potassium** license and its installer.
3. A **Roblox account to be the bot**. Use an account that doesn't hold items
   you'd cry about — the bot account does the trading, so it carries the stock
   that's currently for sale, nothing more. Keep the rest of your items on
   other accounts that never bot.

## 1 · Get the files onto the VPS

On the VPS, open a browser, go to the lootwyn GitHub repo, press **Code →
Download ZIP**, open the zip, and drag the `bot` folder to `C:\bots`.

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

On the site (anywhere, your home PC is fine): sign in with the admin account →
footer → **Deliveries** → **Add a bot**. Label it anything, put the bot's
Roblox username, and copy the token it shows — it's shown **once**.

## 5 · bot.config.json

On the VPS: open `C:\bots\bot`, copy `bot.config.example.json` to
`bot.config.json`, open it with Notepad, and fill:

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

The driver ships with a **logger**: while `LOGGER = true` in `lw-driver.lua`,
it prints every internal call the game makes during a trade.

1. With the bot running, do **one trade by hand** from your second account to
   the bot account (send the trade request, put an item in, accept).
2. Watch the Command Prompt: it prints lines like
   `[send] ReplicatedStorage.Trade FireServer request Bob | …`
3. Open `lw-driver.lua` in the auto-execute folder. In **PART 3** there are
   five blocks marked `-- FILL:`. Copy the real calls from the printed lines
   into them (the comments show the shape each one expects).
4. Set `READY = true` and `LOGGER = false` (same file, top of PART 1's end /
   top of the file).
5. Close and reopen Roblox (so the updated script reloads) and redo step 7 —
   this time nobody touches anything. The bot does the whole trade itself.

If nothing printed during the hand trade, MM2's remotes aren't named "trade" —
in the logger section of the file, change the search word `"trade"` to
`"deal"` or use Potassium's decompiler on the trade menu's script to find the
remote's real name.

## 9 · Make it all start on boot

The VPS will restart sometimes (updates, crashes). Make everything come back
by itself. In **Task Scheduler**, create two basic tasks — both triggered
*When the computer starts*:

1. **The bot program** — Action: start a program →
   Program: `node.exe` · Arguments: `bot.mjs` · Start in: `C:\bots\bot`
2. **The watchdog** — Action: start a program →
   Program: `powershell.exe` · Arguments:
   `-ExecutionPolicy Bypass -WindowStyle Hidden -File C:\bots\bot\watchdog.ps1`
   · Start in: `C:\bots\bot`

The watchdog (`watchdog.ps1`, already in the bot folder) checks once a minute
whether Roblox is running, and when it isn't — crash, update, restart — it
re-opens your private-server link so the client comes back by itself.

**One-time click:** the first time the watchdog opens the server link, Windows
may ask "allow this site to open Roblox?" — tick **always allow** and yes.
After that it's hands-free forever.

## Running several bots on one PC

Potassium can run several Roblox clients at once. For each extra bot account:

1. Copy `C:\bots\bot` to `C:\bots\bot2`, `bot3`, …
2. Log that account into its own Roblox client (Potassium multi-instance).
3. On the site, add another bot and put its new token in the new folder's
   `bot.config.json`.
4. Give each folder its own `listen` port: `8765`, `8766`, `8767`… The drivers
   find each other automatically. Give each its own watchdog task too, with
   its own folder in the arguments.

## Sellers later

When seller listings go live, this exact bundle becomes the seller package: a
seller downloads the same folder, pastes **their own** token from their
Deliveries page, and runs it. Nothing else changes for them.

## If something breaks

- **Orders say the bot client isn't responding** — Roblox is closed or
  disconnected. If the watchdog task is running it should recover within a
  couple of minutes on its own; check Task Scheduler if it doesn't.
- **Trades stopped working after an MM2 update** — the game changed its trade
  calls. Redo step 8 with the logger (flip `LOGGER = true`, one hand trade,
  fix the FILL blocks).
- **An order shows "Needs a person"** — it failed 3 times and is held for you.
  Check the Deliveries page, deliver or refund it, and the queue keeps flowing.
