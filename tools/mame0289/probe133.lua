-- probe133.lua: when does the emulated frame period change, and what does MAME's screen object hold
-- either side of it? Every frame from 505 to 535 pins the switch; every 50th frame from 400 to 700
-- shows the two plateaus that bracket it.
-- The screen's Lua properties (`.width`/`.height`, not methods) report the visible area.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 20
--                                        -autoboot_script probe133.lua

local mame = manager.machine
local screen = mame.screens[":screen"]

local function prop(name)
  local ok, v = pcall(function() return screen[name] end)
  if ok and type(v) == "number" then return v end
  return -1
end

local frames = 0
local function tick()
  frames = frames + 1
  if frames == 20 then
    print("[p133] --- devices ---")
    local tags = {}
    for tag in pairs(mame.devices) do tags[#tags + 1] = tag end
    table.sort(tags)
    for _, tag in ipairs(tags) do
      if tag:find("screen") or tag:find("voodoo") or tag:find("konppc") or tag:find("k037122")
         or tag:find("k033906") or tag:find("model3") then
        print(string.format("[p133] dev %s", tag))
      end
    end
  end
  local perFrame = frames >= 505 and frames <= 535
  local sparse = frames >= 400 and frames <= 700 and frames % 50 == 0 and not perFrame
  if perFrame or sparse then
    print(string.format("[p133] frame=%d secs=%d atto=%018d width=%d height=%d",
      frames, mame.time.seconds, mame.time.attoseconds, prop("width"), prop("height")))
  end
  if frames == 700 then print("[p133] done") end
end

emu.register_frame_done(tick, "p133")
