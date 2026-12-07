# watchdog.ps1 — keeps the bot's Roblox client alive on the VPS.
# Checks once a minute: if Roblox isn't running, it opens your private-server
# link, which brings Roblox back into the server (Potassium re-attaches and
# lw-driver.lua re-runs automatically).
# The first time, the browser page that opens may need one "Join" click; after
# that Roblox remembers. Task Scheduler setup is in SETUP.md step 9.
$ErrorActionPreference = 'SilentlyContinue'
$cfg = Get-Content "$PSScriptRoot\bot.config.json" -Raw | ConvertFrom-Json
$link = $cfg.serverLink
Write-Host "watchdog: watching for Roblox, server link loaded"
for (;;) {
  if (-not (Get-Process RobloxPlayerBeta)) {
    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] Roblox closed - reopening the server link"
    Start-Process $link
    Start-Sleep 120   # give it time to come up before checking again
  }
  Start-Sleep 60
}
