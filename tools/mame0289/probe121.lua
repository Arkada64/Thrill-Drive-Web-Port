-- probe121.lua: the object array from probe120's scan.
--
-- probe120 scanned all 4 MB at frame 1500 and found the fixtures' first three `0021` positions at
-- 0x803E3FF4, 0x803E4030 and 0x803E406C - stride 0x3C, {x, y, z} at +0x00/+0x04/+0x08 - and its
-- control (a span vertex the port reproduces) at 0x8026F7F0 = 0x8026F724 + 4*0x28 + 0x2C, inside the
-- segment table. This dumps the whole array so all 128 positions can be checked against it, along
-- with whatever the records' other fields are (the three `0021` angles are read from
-- `[r16+0x0C/+0x10/+0x14]` at 0x8002F3C4, so they may be here too).
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe121.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local r2 = 0x80247AA4
local frames = 0
local BASE = 0x803E3C00
local LEN = 0x2800

local function words(tag, base, count)
  for i = 0, count - 1, 8 do
    local parts = {}
    for k = i, math.min(i + 7, count - 1) do
      parts[#parts + 1] = string.format("%08X", u32(base + 4 * k))
    end
    print(string.format("[p121] %s+%04X %s", tag, 4 * i - (base - BASE), table.concat(parts, " ")))
  end
end

local function tick()
  frames = frames + 1
  if frames ~= 1500 then return end
  print(string.format("[p121] frame=1500 objtab=%08X seg=%08X sin=%08X",
    u32(r2 + 0x570), u32(r2 + 0x484), u32(r2 + 0x38)))
  words("obj", BASE, LEN / 4)
  words("six", u32(r2 + 0x570) - 0x0C, 0x30 / 4 * 6 + 3)
end

emu.register_frame_done(tick, "p121")
