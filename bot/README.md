# Lootwyn delivery bot

Connects one Roblox delivery account to Lootwyn's delivery queue. Run one copy per account, on the PC or
Windows VPS where that account is logged in to Roblox.

## How an order flows

1. Buyer pays → order is **Paid**. They open **lootwyn…/claim/**, enter the order number, email and their
   Roblox username (checked against Roblox), and pick *join the bot's private server* or *add the bot as a friend*.
2. The order is **Queued**. Lootwyn gives it to an online, free bot that **holds every item** in the order.
3. This program sees the order and shows it. The buyer's page shows the bot's name, avatar and the
   private-server button, live.
4. Each step you report (J → T → D) updates the buyer's page within 4 seconds.
5. **Delivered**: the bot's stock goes down by what was traded.
6. **Failed**: the order goes back in the queue (another bot can take it). After 3 failures it shows as
   **Needs a person** on the Deliveries page.

If this program stops or the PC goes offline, Lootwyn notices within ~3 minutes and frees the order.

## Set up (Windows)

1. Install Node.js 18 or newer (nodejs.org, LTS).
2. On the website: sign in with the admin account → footer → **Deliveries** → **Add a bot**
   (label + the bot's Roblox username). Copy the token it shows — it is shown once.
3. In Roblox, open MM2 on the bot account, create a **private server**, and copy its share link
   (`https://www.roblox.com/share?code=…&type=Server`).
4. In this folder copy `bot.config.example.json` to `bot.config.json` and fill in `token` and `serverLink`.
   Keep `bot.config.json` private: the token lets anyone act as this bot. (You can make a new token on the
   Deliveries page at any time; the old one stops working.)
5. Run `node bot.mjs` in a terminal. Leave it open.

Keys while it runs: **J** buyer is with you · **T** trade sent · **D** trade accepted · **F** failed · **P** pause.

Big orders: MM2's trade window holds 4 different items (any number of copies each), so an order with more
than 4 different items is split into several trades, all from the same bot. The program shows one trade at
a time; **D** moves to the next, and after the last one the order is delivered. The buyer's page shows
"1 of 3 trades accepted". If it fails halfway, only the trades not yet done are retried.

## Stock

Set each bot's stock on the Deliveries page (*Set stock*), or put a `stock.json` next to this file and it is
sent when the program starts:

```json
[{ "k": "mm2-godlies-harvester", "n": "Harvester", "q": 8 }]
```

When orders wait for items no bot has, the Deliveries page lists them under **Buy on BHOPP** with the
live cost and a link. Buy them on BHOPP with the bot account as the receiver (the BHOPP seller sends a
private-server link and trades the bot), then add the stock.

## Why the trade itself is done by a person (for now)

The big sites run "auto delivery" by keeping stock on many bot accounts and a person or a script doing the
trade. A script that drives the Roblox client (an executor, injected Lua, or screen-clicking) breaks
Roblox's Terms of Use, gets accounts banned with their whole inventory, and breaks whenever MM2 changes its
trade screen. This program keeps everything else automatic — queue, assignment, retries, live buyer page,
stock, logs — so one person can handle several bots at once, and a different driver can be dropped into
`drivers/` later without touching the website.
