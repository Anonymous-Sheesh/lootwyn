# Lootwyn: guide for any AI or developer working on this repo

Lootwyn is a game-item marketplace built to beat Eldorado.gg, G2G and PlayerAuctions on price. Right now buyers see
**Murder Mystery 2 (MM2) only**. The "House" (Lootwyn itself) buys MM2 items on **BHOPP** (the cheapest source) and resells
them, priced live under the competitors. Items are delivered in game by Lootwyn's own Roblox "bot" accounts, with a
person doing the trade and the website doing everything else.

- Live test site: https://lootwyn.ibaddie.workers.dev (Cloudflare Workers). Future domain: lootwyn.gg (not connected yet).
- Owner: Ayad. Business: Lootwyn, Australia, lootwyn@gmail.com. **Never publish a street address.**
- Admin account: lootwyn@gmail.com (role `admin` in the database). Never ask for, type or store its password.

## How changes go live (you only need GitHub)

There is nothing to run by hand. **Push to `main` and GitHub Actions does the rest.**

| Workflow | File | When | What it does |
|---|---|---|---|
| Publish site | `.github/workflows/deploy.yml` | every push that touches `index.html`, `worker/**`, `wrangler.toml` or `checker/build.mjs` (or "Run workflow") | builds `dist/` (one page per item, via Playwright) and deploys the Worker + pages to Cloudflare. ~5 min |
| Live MM2 prices | `.github/workflows/prices.yml` | every ~15 min (cron) | scrapes BHOPP, Eldorado, G2G, StarPets, etc., writes `img/prices.json` (prices, our FX rates and each site's own rates as `sfx`) + images/history, commits them, rebuilds and deploys |
| Database change | `.github/workflows/db.yml` | "Run workflow" only | runs one SQL file from `db/migrations/` on the **live** D1 database |

Both deploy workflows use the repo secret `CLOUDFLARE_API_TOKEN`. It already exists. You never need to see it.

After pushing, check the run: `gh run list -R Anonymous-Sheesh/lootwyn -L 3` and `gh run watch <id> --exit-status`.
If a deploy fails with a Cloudflare 5xx or timeout, just re-run it (`gh run rerun <id> --failed`).

**Database changes:** write `db/migrations/YYYY-MM-DD-what.sql` (prefer `CREATE TABLE IF NOT EXISTS` / one `ALTER` per file),
also update `db/schema.sql`, push, then trigger it with
`gh workflow run db.yml -R Anonymous-Sheesh/lootwyn -f file=YYYY-MM-DD-what.sql`.
Deploy code that *needs* a new column only after the migration has run.
This workflow needs the Cloudflare token to include **Account › D1 › Edit** (the owner adds it at dash.cloudflare.com/profile/api-tokens).
If it fails with "Authentication error [code: 10000]", that permission is missing: ask the owner, don't work around it.

## Map of the code

| Path | What |
|---|---|
| `index.html` | The whole front end: one file (HTML + CSS + JS). Hash routes in previews (`#g-mm2-items`), real paths on the live site (`/mm2/items/`): `PATHMODE` comes from `<meta name="lw-mode">` that the build adds. |
| `worker/index.js` | Cloudflare Worker: serves `dist/`, plus all `/api/*`: `check` (live price check), `quote` (server-side House price for checkout), `geo` (currency from country), auth (email + password with PBKDF2, `lw_s` HttpOnly session cookie, Google/Discord OAuth), seller applications. |
| `worker/delivery.js` | Orders, claim page API, delivery bots, stock, the delivery queue, admin APIs (`/api/admin/*`), test orders, site settings, seller dashboard (`/api/seller/*`), support tickets (`/api/support/*`, shown in Messages; staff reply in Admin → Support), game requests with real votes (`/api/requests`). |
| `checker/collectors.mjs` | Scrapers per site (BHOPP API `api.sublimelistings.com:5000`, Eldorado APIs, G2G `sls.g2g.com`, Shopify shops, BloxCart, StarPets). |
| `checker/merge.mjs`, `run.mjs` | Merge offers per item, images (`clean.mjs` removes backgrounds), 7/30-day sales, trade values (BHOPP values feed), currency rates. |
| `checker/build.mjs` | Prerenders every page with Playwright into `dist/`, plus sitemap, robots, icons. |
| `bot/` | The delivery-bot program for the PC where a bot Roblox account plays (`node bot.mjs`). See `bot/README.md`. |
| `db/schema.sql` | What the live D1 database looks like (tables: users, sessions, seller_apps, login_attempts, orders, order_events, bots, bot_stock, bot_log, settings). |
| `DESIGN.md` | **Read before any visual or copy change.** Voice (leader tone, never name rivals in headlines), type (Figtree + Bricolage Grotesque, self-hosted in `fonts/`), colours, icons (no emoji), components. |
| Help window (support) | All support with Lootwyn happens in the help window (button bottom right, and inline on /support/). Home: start a conversation, your conversations, quick answers. Tap-only answers (`HT`) until the person asks for a human; then it's a free chat (text + screenshot) that continues in the same window. Tickets have `side` (buyer/seller, shown as two tabs in Admin → Support) and `gkey` so guests can keep chatting without an account. APIs: `/api/support/ticket`, `/thread`, `/reply`, `/close`, `/read`, `/eta`. |
| Messages page | `/messages/` is for buyer↔seller order chats only (empty until checkout opens). Not for support. |
| Profiles | `/profile/?id=<username>` (public; only the owner sees Edit). Usernames are unique (case-insensitive) and names containing lootwyn/admin/support/staff are reserved. API: `/api/profile` (own bio + avatar), `/api/avatar/<id>`, `/api/people/<username or id>`. |
| Suspensions | Table `strikes`. Ladder: 1 day, 3 days, 1 week, 1 month, 6 months, 1 year, permanent (`LADDER` in delivery.js); Admin → Users suggests the next step, staff can pick any. Suspended people **can sign in** and see a red notice with the reason on every page, but every seller/profile/request POST returns 403 (`strikeOf`), their shop is paused and their bots are switched off. "Lift" ends it early and stops it counting. |
| Support tools | Admin → Support: buyer/seller tabs, timer, Resolved / "Close: they went quiet" (after 5 min) / Close / Delete. Closing posts a notice and **locks** the chat (customers can't reply; staff can reopen). Customers can close from their list and delete closed chats. Closed conversations are deleted for everyone 30 days after closing; pictures as soon as they close. Waiting on the customer 24 h → auto-close. New customer messages ring the Lootwyn chime for staff (every 20 s on the Support tab). |
| Sounds | `lwChime()`: the Lootwyn notification sound (3 rising bell notes, WebAudio, no file). One switch for everyone (`lw_sound`): bell in the help window header and "Notification sounds" in the account menu; turning it on plays it. Rings on new support replies. |
| Off-site contact | `offsite()` in index.html flags Instagram/Snapchat/Telegram/Discord/WhatsApp/phone/outside links etc.: warning banner in Messages, warning under the message box, "Off-site" tag for staff. Bios refuse them server-side. Use it for buyer↔seller order chats when they exist. |
| My offers (seller) | `/seller/`. Stock rows have an `account`: `''` = by hand (no account needed), otherwise a game account whose bot can be switched on/off (`/api/seller/botpower`, bots.enabled). Any game's items (`<game>-<item>` keys). All edits are optimistic (UI first, save in background). |
| `brand/` | Logo (purple #5b2fb3 rounded square, white slanted L, gold crown #f5b82e). |

## Key rules in the code (don't break these)

- **Pricing** (`quote()` in index.html, `houseQuote()` in worker; rules `PRDEF {minMarkup:10, goodMarkup:25, undercut:1, defMarkup:30, share:25}`;
  admins can override them in Admin → Settings, stored in D1 `settings.pricing`, applied on both client and server).
  The House must **never sell below BHOPP cost + minMarkup**. If BHOPP is sold out (`cost` null), there is no House offer.
  Checkout must use `/api/quote` (server price), never a price sent by the browser.
- **Which games buyers see:** `LIVE_GAMES=['mm2']` in index.html. Other games stay hidden from buyers and from the sitemap.
  Admins see all games marked "hidden". To launch a game, finish it, then add it to `LIVE_GAMES`. The home page, top menu and
  rows reshape themselves for 1, 2, 3… live games.
- **Honesty on the live site:** no fake reviews, ratings, orders, votes, balances or sales counts. New store = "no reviews yet". Wallet, Orders, Messages and Request a game all read real data.
- **Staff-only data** (BHOPP cost, profit) is only rendered when `body.staff` is set (admin signed in). Never put it in prerendered HTML.
- **Delivery:** MM2 trades hold 4 different items per side, so orders are split into trades of 4 (`tradesFor`), all from one bot
  that holds every item. Failed deliveries go back to the queue; after 3 failures they show as "Needs a person".
- **Design:** flat, no gradients-for-decoration, no "AI look". Solid purple `#5b2fb3` (dark mode `#a48af2`), green only for savings.
  Card shows price + a "Save $X" chip only when the saving is ≥ $0.50 and ≥ 2%.

## How to check your work

- Syntax: `node --check worker/index.js worker/delivery.js` and parse every `<script>` in index.html
  (`node -e "const s=require('fs').readFileSync('index.html','utf8');for(const x of s.matchAll(/<script>([\s\S]*?)<\/script>/g))new Function(x[1])"`).
- Local run: `npx wrangler@4 d1 execute lootwyn --local --file db/schema.sql`, then `npx wrangler@4 dev --local`. For path-mode pages
  locally, copy index.html into `dist/404.html` with `<meta name="lw-mode" content="path">` added in `<head>`.
- After deploy, open the live site and look at the page you changed (desktop and phone width). Admin pages need the admin account
  signed in, so ask the owner to look at those, or test the API with a local admin user.

## Open work (as of Dec 2026)

1. **Payments** (card + crypto) — checkout, wallet spending and withdrawals must refuse suspended accounts (`strikeOf(env, user)` → 403), like the seller endpoints already do. The one blocker for selling to the public. Checkout currently says "Checkout opens soon". Must price through `/api/quote`, create the order
   (`orders` table, status `paid`) and email the buyer their claim link (`/claim/?c=<claim_token>`).
2. **Google/Discord sign-in**: code is done. It switches on when the owner adds the 4 Worker secrets. Redirect URIs:
   `https://lootwyn.ibaddie.workers.dev/api/auth/oauth/google/callback` and `.../discord/callback`.
3. **Seller items in the shop**: the seller dashboard (/seller/: accounts, stock by picture, prices, delivery mode, go-live) is done; seller stock still needs to appear as offers on item pages, and seller order cards need checkout.
4. **lootwyn.gg**: move the domain to Cloudflare, uncomment `routes` in wrangler.toml, build for https://lootwyn.gg
   (`prices.yml` and `deploy.yml` pass the site URL to build.mjs), allow robots (build.mjs blocks robots on workers.dev).
5. **Business**: register an ABN / business name in Australia before taking payments.

## 2-step verification
TOTP (30 s, 6 digits, SHA-1) in `worker/index.js` (`twoStep`, `secondFactor`, `/api/auth/2fa`). Password and Google/Discord sign-in both stop at a code step when it's on (`mfa_tickets`, 10 min, 5 tries). 8 one-time backup codes, stored hashed. Sellers (role `seller`) can't make any `/api/seller/*` POST without it (`code: need2fa`); buyers are only encouraged. QR code drawn by `js/qr.js` (MIT, loaded only in the setup wizard); if it fails the wizard switches to the typed key.

## Store credit (/wallet/)
One balance per account, kept as rows in `ledger` (+ in, − out; `avail` = when it becomes spendable, so sellers' earnings can wait out the buyer's protection). Cancelling or refunding a paid order in Admin puts the order total back as store credit (once, never for test orders). Buyers spend it on Lootwyn's own items from the cart (`/api/wallet/pay`, prices from the server, debit in one conditional INSERT so it can't go negative). Sellers can also withdraw (`/api/wallet/withdraw`, PayPal / USDT TRC20 / Wise, min $10) — requires 2-step verification; staff send it by hand and mark it in Admin → Users. With 2-step on, paying with credit, withdrawing and signing in all ask for the code. When seller orders exist, credit the seller with a `sale` row whose `avail` is the end of the protection period.
