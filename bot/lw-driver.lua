-- ════════════════════════════════════════════════════════════════════════════════
-- lw-driver.lua — Lootwyn automatic trade driver, run by Potassium.
-- Copy this file into Potassium's auto-execute folder (bot/SETUP.md, step 3).
-- Every Roblox client Potassium attaches to then becomes a Lootwyn bot for
-- whatever account is signed in: it finds its daemon on localhost and does the
-- jobs the website's queue hands down — wait for the buyer, trade, confirm.
--
-- TWO one-time steps, SETUP.md step 8 walks you through both:
--   1. LOGGER (below) starts ON. Do ONE trade by hand and every call the game
--      makes (request, add item, ready, confirm) prints to the daemon console.
--   2. Copy those calls into the FILL blocks in PART 3, set READY = true.
-- Until READY = true this script refuses to trade — the order fails back to
-- the queue instead of half-trading. Safe by default.
-- ════════════════════════════════════════════════════════════════════════════════

local Players         = game:GetService("Players")
local HttpService     = game:GetService("HttpService")
local TeleportService = game:GetService("TeleportService")
local LocalPlayer     = Players.LocalPlayer

local LOGGER = true    -- step 8: on = print every trade call the game makes. Turn off after filling.
local READY   = false  -- step 8: flip to true once every FILL block is filled and tested.

-- ── PART 1 · http + find the daemon (localhost only) ──────────────────────
local http = (syn and syn.request) or http_request or (http and http.request) or request
if not http then warn("[lw] no http function in this executor — can't run") return end

local function call(method, path, body)
  local ok, res = pcall(http, {
    method = method, url = path,
    headers = { ["content-type"] = "application/json" },
    body = body and HttpService:JSONEncode(body) or nil,
  })
  if not ok or not res or not res.Success then return nil end
  if res.StatusCode == 204 or not res.Body or res.Body == "" then return {} end
  local ok2, data = pcall(HttpService.JSONDecode, HttpService, res.Body)
  return ok2 and data or {}
end

local BASE = nil  -- e.g. "http://127.0.0.1:8765"
local function findDaemon()
  for port = 8765, 8774 do
    local b = "http://127.0.0.1:" .. port
    local d = call("GET", b .. "/hello?bot=" .. LocalPlayer.Name)
    if d and d.ok then BASE = b print("[lw] daemon found on port " .. port) return end
  end
end

local function post(type, extra)
  if not BASE then return end
  local ev = { bot = LocalPlayer.Name, type = type }
  if extra then for k, v in pairs(extra) do ev[k] = v end end
  call("POST", BASE .. "/event", ev)
end

-- ── PART 2 · logger — one manual trade reveals the whole protocol ─────────
if LOGGER then
  local function fmt(...)
    local out = {}
    for i = 1, select("#", ...) do out[i] = tostring((select(i, ...))) end
    return table.concat(out, " | ")
  end
  for _, inst in ipairs(game:GetDescendants()) do
    if inst:IsA("RemoteEvent") and inst.Name:lower():find("trade", 1, true) then
      inst.OnClientEvent:Connect(function(...)
        post("log", { msg = "[recv] " .. inst:GetFullName() .. " " .. fmt(...) })
      end)
    end
  end
  local old
  old = hookmetamethod(game, "__namecall", function(self, ...)
    local method = getnamecallmethod()
    if (method == "FireServer" or method == "InvokeServer") and self.Name:lower():find("trade", 1, true) then
      post("log", { msg = "[send] " .. self:GetFullName() .. " " .. method .. " " .. fmt(...) })
    end
    return old(self, ...)
  end)
  post("log", { msg = "logger on — do one trade by hand and watch the daemon console" })
end

-- ── PART 3 · MM2 trade internals — THE FOUR FILLS ─────────────────────────
-- Fill each block from the logger output (or Potassium's decompiler on MM2's
-- trade LocalScripts). If trades stop working after an MM2 update, redo the
-- logger step — the calls are the only thing that changes.

-- FILL: the remote the trade system runs on, e.g.:
-- local TRADE_REMOTE = game:GetService("ReplicatedStorage"):WaitForChild("Trade")
local TRADE_REMOTE = nil

local function requestTrade(username)
  -- FILL: e.g. TRADE_REMOTE:FireServer("request", username)
  error("FILL: requestTrade")
end

local function addItem(itemName, qty)
  -- FILL: e.g. TRADE_REMOTE:FireServer("add", itemName, qty)
  error("FILL: addItem")
end

local function theirSideReady()
  -- FILL: read the trade-window state (gui or remote callback) → true/false
  error("FILL: theirSideReady")
end

local function confirmTrade()
  -- FILL: e.g. TRADE_REMOTE:FireServer("confirm")
  error("FILL: confirmTrade")
end

local function tradeFinished()
  -- FILL: the completion signal — window closed with a success callback
  error("FILL: tradeFinished")
end

-- ── PART 4 · the trades ───────────────────────────────────────────────────
local function waitForPlayer(name, ms)
  local t0 = os.clock()
  while not Players:FindFirstChild(name) do
    if (os.clock() - t0) * 1000 > ms then return false end
    task.wait(1)
  end
  return true
end

local function runTrade(job)  -- mode "send": we deliver to the buyer
  if not READY then
    post("failed", { id = job.id, msg = "lw-driver.lua is not READY — fill the FILL blocks (SETUP.md step 8)" })
    return
  end
  if not waitForPlayer(job.with, job.waitPlayer or 600000) then
    post("failed", { id = job.id, msg = job.with .. " never joined the server" })
    return
  end
  post("state", { id = job.id, status = "connecting", msg = job.with .. " is with the bot" })

  requestTrade(job.with)
  post("state", { id = job.id, status = "trading", msg = "trade sent to " .. job.with })

  for _, it in ipairs(job.items) do
    addItem(it.n, it.q)
    task.wait(0.4 + math.random() * 0.4)  -- human-ish pacing, not machine metronome
  end

  local t0 = os.clock()
  while not theirSideReady() do
    if (os.clock() - t0) * 1000 > (job.limit or 480000) then
      post("failed", { id = job.id, msg = job.with .. " never readied the trade" })
      return
    end
    task.wait(1)
  end
  confirmTrade()

  t0 = os.clock()
  while not tradeFinished() do
    if (os.clock() - t0) * 1000 > 60000 then
      post("failed", { id = job.id, msg = "trade never completed after confirming" })
      return
    end
    task.wait(1)
  end
  post("trade_done", { id = job.id, trade = job.trade })
end

local function runReceive(job)  -- mode "receive": the BHOPP seller trades to us
  -- FILL: hook the incoming trade request (same TRADE_REMOTE's OnClientEvent —
  -- the logger shows the exact event when a seller trades you), wait for it
  -- from job.with, verify the offered items match job.items, then
  -- confirmTrade() and post trade_done like runTrade does above.
  if not READY then
    post("failed", { id = job.id, msg = "lw-driver.lua is not READY — fill the FILL blocks (SETUP.md step 8)" })
    return
  end
  post("failed", { id = job.id, msg = "receive mode not filled yet — see the FILL comment in runReceive" })
end

-- ── PART 5 · main loop — find the daemon, take jobs ───────────────────────
local LAST_SEQ = 0
task.spawn(function()
  while true do
    if not BASE then findDaemon() end
    if BASE then
      local job = call("GET", BASE .. "/next?bot=" .. LocalPlayer.Name .. "&seq=" .. LAST_SEQ)
      if job and job.seq and job.seq ~= LAST_SEQ then
        LAST_SEQ = job.seq
        if job.kind == "join" then
          post("log", { msg = "joining server " .. tostring(job.placeId) })
          TeleportService:TeleportToPlaceInstance(job.placeId, job.jobId)
        elseif job.kind == "trade" then
          if job.mode == "receive" then runReceive(job) else runTrade(job) end
        end
      end
    end
    task.wait(2 + math.random() * 1.5)
  end
end)
