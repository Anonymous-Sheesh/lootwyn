# sourcer — the BHOPP half

plain words: when lootwyn sells an item it doesn't own yet, something has to
buy it from BHOPP. this is that something. it:

1. places the order on bhopp.com (cheapest listing — the site picks which
   one, this just executes it)
2. chats with the human seller automatically: says our bot's roblox username
3. watches the chat for their server link
4. tells the game bot: join that server, accept their trade, check the items
   (same driver that delivers to buyers — one driver, two directions)
5. confirms the order on BHOPP so the seller gets their escrow money

every "seller is a human" case has a deadline. these are the real cases from
your own order history, and what happens in each:

| what goes wrong | what happens |
|---|---|
| seller replies in 2–5 min (the usual) | fine — normal flow |
| seller away, first reply slow | window is 15 min for their first word |
| seller says nothing for 15 min | auto-cancel + refund, next cheapest listing |
| seller cancels the order | caught from the status lines, refund lands in wallet, re-source |
| paid but nothing delivered in 45 min | auto-cancel + refund, re-source |
| trade has wrong / missing items | bot never confirms, refund path |
| seller delivers while the PC is off | deadline still fires on the site, buyer auto-refunded |

the buyer never sees any of this — their page just says the items are being
gotten ready, and either the items arrive or their money comes back.

## the 10-minute capture (one time, fills the four FILL blocks)

the only thing this module needs from you is the four internet addresses
bhopp.com calls when a human shops. you record them by shopping once:

1. open Chrome, logged in to bhopp.com
2. press **F12** → **Network** tab → filter box: type **Fetch/XHR**
3. buy the cheapest listing on the market like you normally would
4. watch the Network list fill up. you need four requests:
   - the one that **creates the order** (a POST, fires when you press
     PLACE ORDER)
   - the one that **loads the chat** (repeats while the order page is open)
   - the one that **sends a chat message** (fires when you type "hi")
   - the one that **confirms the order** (the confirm button after the trade)
5. for each: click it → **Headers** tab (URL + method), and **Payload** tab
   (what got sent). Right-click the request → Copy → **Copy as fetch** works
   too — paste me those, but **delete the `cookie:` and `authorization:`
   lines first**, keep those to yourself
6. also: F12 → **Application** → Local Storage → bhopp.com → the value named
   **bhopp.token** → save it into `sourcer.token.txt` next to this file.
   it stays on your PC, never in chat, never in the repo
7. send me the four request descriptions — I fill the four `// FILL:` blocks
   in `sourcer.mjs` and push the update

## testing

```
node sourcer.mjs resolve "https://www.roblox.com/share?code=...&type=Server"
```
works right now, zero setup — turns a share link into the numbers the game
bot needs to join that exact server.

```
node sourcer.mjs watch <order-id>
```
live view of an order's chat after the FILLs are in.

```
node sourcer.mjs buy "Harvester" 1
```
full dry run before the game bot exists: it places the order and does the
chat itself, then asks **you** to join the server and do the trade by hand,
then it confirms the order. when the game bot is wired up, this same command
runs with nobody touching anything.
