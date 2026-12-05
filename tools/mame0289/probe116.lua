-- probe116.lua: the two runtime tables the twelve span-block halfwords need, at the frame the
-- fixture came from.
--
-- §58 left the twelve halfwords derived rather than computed because the segment table at
-- [r2+0x484], its index table at [r2+0x488] and the (sin, cos) table at [r2+0x38] are RAM built at
-- run time. This dumps all three at frames 1499, 1500 and 1501 - the list is read at frame done, and
-- the allocator runs inside the frame, so the frame whose table reproduces the fixture's vertex
-- words is the one the list was drawn from.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe116.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local r2 = 0x80247AA4
local frames = 0
local wanted = { [1499] = true, [1500] = true, [1501] = true }

-- eight words per line, so a 0x1048-byte table is 131 lines and the log stays parseable
local function words(tag, base, count)
  for i = 0, count - 1, 8 do
    local parts = {}
    for k = i, math.min(i + 7, count - 1) do
      parts[#parts + 1] = string.format("%08X", u32(base + 4 * k))
    end
    print(string.format("[p116] %s+%04X %s", tag, 4 * i, table.concat(parts, " ")))
  end
end

local function tick()
  frames = frames + 1
  if not wanted[frames] then return end
  local seg = u32(r2 + 0x484)
  local idx = u32(r2 + 0x488)
  local sin = u32(r2 + 0x38)
  local list = u32(r2 + 0x08)
  print(string.format(
    "[p116] frame=%d seg=%08X idx=%08X sin=%08X list=%08X cursor=%08X len=%08X",
    frames, seg, idx, sin, list, u32(list + 0x18), u32(list + 0x1C)))
  print(string.format("[p116] cam %08X %08X %08X %08X %08X %08X",
    u32(r2 + 0x18), u32(r2 + 0x1C), u32(r2 + 0x20), u32(r2 + 0x2C), u32(r2 + 0x30), u32(r2 + 0x34)))
  words("seg", seg, 0x1048 / 4)   -- 105 slots of 0x28
  words("idx", idx, 0x69)         -- one word per slot, the order the draw walks
  words("sin", sin, 0x2000 / 4)   -- the (sin, cos) pair table
  -- the two structs the distance gate reads: r23 = [r2+0x34], r31 = [r2+0x2C]
  words("cam", u32(r2 + 0x34), 16)
  words("st2C", u32(r2 + 0x2C), 8)
end

emu.register_frame_done(tick, "p116")
