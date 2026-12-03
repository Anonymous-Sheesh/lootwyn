# Lootwyn

The Lootwyn marketplace site, plus the live MM2 price checker.

## How the live prices work
- `.github/workflows/prices.yml` runs every 15 minutes on GitHub's servers (your PC can be off).
- It opens BHOPP, Eldorado, G2G, MM2Cheap, Bloxxer, Luger.gg, BloxCart and StarPets in a headless Chrome,
  reads every MM2 item's cheapest in-stock price and a link to it, and writes `img/prices.json`.
- The site reads `img/prices.json` and prices every House item:
  just under the rival sites it beats (Eldorado first), never below BHOPP cost + minimum markup.
  Buyers only see the sites we beat, each with a "Check" link that opens that item on that site.
- Rules (minimum markup, good-profit line, how much to undercut) are on the House pricing page.

## Refresh right now
GitHub → Actions → "Live MM2 prices" → Run workflow.

## If a site stops showing
Open the latest run in Actions. Each site prints how many prices it read, or FAILED with the reason.
A site that blocks GitHub's servers needs a proxy (see `checker/run.mjs`, `chromium.launch`).
