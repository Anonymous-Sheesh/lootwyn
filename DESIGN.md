# Lootwyn design system

Read this before changing anything people see. The goal: a marketplace that looks like an established company,
not a template. Every decision below has a reason; keep them unless you have a better reason.

## Voice
- **Leader, not challenger.** We set the price; we don't chase anyone. Headlines, titles and meta descriptions never name
  another marketplace. Say "below market price" and "rechecked against the biggest marketplaces every 15 minutes".
  Competitor names appear only as data (fee tables, per-item price checks), where they help people verify us.
- **Specific beats loud.** "Every 15 minutes", "within 7 days", "our own bots" — never "best", "#1", "trusted by thousands".
- **Honest by construction.** No fake reviews, counts, timers, scarcity or balances (also Australian Consumer Law).
  Empty states say so plainly ("No feedback yet") and explain what will appear.
- Short sentences, plain words a 12-year-old understands. No exclamation marks in UI copy.

## Type
- Body: **Figtree** (variable 300–900). Headlines (h1, h2, hero, page titles): **Bricolage Grotesque** (200–800).
- Self-hosted in `/fonts` (latin subset, ~60 KB total, preloaded). No Google Fonts requests.
- Numbers that line up (prices, stats): `font-variant-numeric: tabular-nums`.

## Colour
- Brand purple `#5b2fb3` (dark mode `#a48af2`) for actions, links and our own voice. Flat, never a gradient.
- Green (`--save`) only for savings and "solved". Red only for errors and suspensions. Gold `#f5b82e` only in the logo crown.
- Surfaces: `--bg`, `--card`, `--soft`, `--line`. Text: `--ink`, `--mute`.

## Shape and spacing
- Buttons 40px high (big 48–52px), radius 6px. Inputs and dropdowns 40px, radius 6px. Cards radius 8–14px, 1px `--line`.
- Side-by-side buttons or cards are always the **same size**: use `.pair` (two equal columns) or `.g2/.g3` grids.
- Containers nest at most two levels. No decorative accent bars, glows or glass.

## Icons
- One family: 24px grid, 1.9 stroke, round caps (`sv(name)` in index.html, `SV` map). **No emoji anywhere** — they look
  different on every device. The text marks ✓ ✕ ★ → are fine.

## Components
- **Dropdowns:** every `<select>` is turned into the branded dropdown automatically (`fsEnhance`). Keep writing plain
  `<select>` elements; setting `.value` from code updates the label.
- **Avatars:** `pav(person, size)` — their photo, the Lootwyn logo for the team (rounded square = official), else their initial.
- **Help assistant:** tap-only flows in `HT`; each answer ends with "Did that solve it?". "No" hands over to a person with
  the conversation attached, a label (Delivery, Payments, Funds, Account, Selling, Appeal, Other) and an honest wait time.
- **Motion:** 120–180 ms fades/slides on open; nothing moves on its own; respect `prefers-reduced-motion`.

## Check before shipping
Desktop 1440px and phone 390px, light and dark. Equal-size pairs, no clipped text, no emoji, focus rings visible,
keyboard works (Tab, arrows, Escape) in menus and dropdowns.

## Header order
Logo · Search · **Sell** (purple outline pill) · one preferences pill (currency | theme) · icon group (Messages, Activity, Cart) · Admin (staff only) · Account or Sign in.
Orders and Support are not top links: Orders is in the account menu and Support is the help button. On phones the search drops to its own row, Sell and the theme toggle move out (Sell lives in the account menu), and signed-out visitors don't see Messages or Activity.

## Prices in other currencies
Marketplaces convert US dollars with their own rate, not the bank's. The checker records each site's real rate (`sfx` in `img/prices.json`): Eldorado from its `exchangeRate` per currency, G2G by comparing the same offers in USD and the other currency, StarPets from its own rate table (euros only). With a rate, the price check shows exactly what that site shows. Shops that only charge in US dollars get "≈" and a line saying so. Never mix the two without saying which is which.

## Settings page (/settings/)
Hero with avatar and an honest "Account strength" ring (picture, bio, password, two ways to sign in, good standing). Left section nav (chips on phones), then cards: Account (username once per 30 days, email private), Sign-in (password, connect/disconnect Google or Discord, never leaving zero ways in), Devices (every signed-in device with browser, country, last active; sign out one or all others), Preferences (currency, theme, sounds; saved on this device), Standing (strike history in the open), Your data (JSON download, delete account with typed confirmation; orders kept without personal details).
