-- probe134.lua: is MAME's screen object itself reconfigured at frame 514 (the first 17.120 ms
-- interval, per probe133)? The Lua screen exposes width/height as properties (.width, .height), not
-- methods, and device state is a table of entries with .value.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                                        -autoboot_script probe134.lua

local mame = manager.machine
local screen = mame.screens[":screen"]
local voodoo = mame.devices[":voodoo0"]
local konppc = mame.devices[":konppc"]

local function get(dev, name)
  local ok, st = pcall(function() return dev.state end)
  if not ok or st == nil then return nil end
  local e = st[name]
  if e == nil then return nil end
  local ok2, v = pcall(function() return e.value end)
  if ok2 and type(v) == "number" then return v end
  return nil
end

local function keys(dev, filter, limit)
  local ok, st = pcall(function() return dev.state end)
  if not ok or st == nil then return "no-state" end
  local out = {}
  for k in pairs(st) do
    local ks = tostring(k)
    if filter == nil or ks:find(filter) then out[#out + 1] = ks end
  end
  table.sort(out)
  local keep = {}
  for i = 1, math.min(#out, limit or 14) do keep[#keep + 1] = out[i] end
  return table.concat(keep, ",") .. " (" .. tostring(#out) .. ")"
end

local frames = 0
local function tick()
  frames = frames + 1
  if frames == 100 then
    local okw, w = pcall(function() return screen.width end)
    local okh, h = pcall(function() return screen.height end)
    print(string.format("[p134] screen.width ok=%s val=%s | screen.height ok=%s val=%s",
      tostring(okw), tostring(w), tostring(okh), tostring(h)))
    print("[p134] screen keys: " .. keys(screen, nil))
    print("[p134] voodoo keys: " .. keys(voodoo, nil))
    print("[p134] konppc keys: " .. keys(konppc, nil))
  end
  if frames >= 510 and frames <= 518 then
    local okw, w = pcall(function() return screen.width end)
    local okh, h = pcall(function() return screen.height end)
    print(string.format("[p134] frame=%d secs=%d atto=%018d screen.width=%s screen.height=%s konppc0=%s",
      frames, mame.time.seconds, mame.time.attoseconds,
      tostring(w), tostring(h), tostring(get(konppc, "m_reg0"))))
  end
  if frames == 518 then print("[p134] done") end
end

emu.register_frame_done(tick, "p134")
