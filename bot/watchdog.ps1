# Lootwyn watchdog — keeps the Roblox client alive on the VPS
#
# What it does: every 60 seconds, checks if a Roblox client is running.
# If it isn't (crash, update, restart), it re-opens the private-server link
# so Roblox relaunches straight back into the bot's server.
#
# Set it up: see SETUP.md, step 9. It reads serverLink from bot.config.json —
# the same file the bot uses — so there's nothing to configure twice.

$ErrorActionPreference = 'SilentlyContinue'

$botDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cfg = Get-Content (Join-Path $botDir 'bot.config.json') -Raw | ConvertFrom-Json
$link = $cfg.serverLink
if (-not $link) {
    Write-Host 'watchdog: no serverLink in bot.config.json - nothing to relaunch. Fix the config and restart the task.'
    exit 1
}

# Relaunch at most every 3 minutes so a slow-starting Roblox doesn't get opened twice.
$coolDown = [timespan]::FromMinutes(3)
$lastLaunch = [datetime]::MinValue

function Get-RobloxExe {
    # Prefer the newest installed client...
    $exe = Get-ChildItem "$env:LOCALAPPDATA\Roblox\Versions" -Recurse -Filter 'RobloxPlayerBeta.exe' |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($exe) { return $exe.FullName }
    # ...fall back to whatever Windows has registered for roblox:// links.
    $proto = (Get-ItemProperty 'HKCU:\Software\Classes\roblox\shell\open\command' -ErrorAction SilentlyContinue).'(default)'
    if ($proto) { return ($proto -replace '"', '').Trim() }
    return $null
}

Write-Host "watchdog: running - relaunching Roblox into the private server whenever it dies"

while ($true) {
    Start-Sleep -Seconds 60

    # Game running? Nothing to do.
    if (Get-Process -Name 'RobloxPlayerBeta' -ErrorAction SilentlyContinue) { continue }

    if ((Get-Date) - $lastLaunch -lt $coolDown) { continue }

    if (-not (Get-RobloxExe)) {
        Write-Host 'watchdog: Roblox not installed yet - waiting.'
        continue
    }

    Write-Host "watchdog: Roblox not running - opening the private server"
    Start-Process $link
    $lastLaunch = Get-Date
}
