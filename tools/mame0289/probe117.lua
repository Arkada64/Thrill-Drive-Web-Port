-- probe117.lua: the segment table and its order table for the frames whose records are still in the
-- list at frame 1500.
--
-- probe116 showed the list is a ring that keeps what the earlier frames wrote: frame 1500's table
-- only has 11 flagged slots, while the fixture holds 139 blocks, and 11 of the fixture's vertex
-- triples appear verbatim in the three frames probe116 dumped. So the fixture's 139 blocks are
-- roughly twelve frames of this loop's output; this dumps those frames.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe117.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local r2 = 0x80247AA4
local frames = 0
local first, last = 1440, 1500

local function words(tag, base, count)
  for i = 0, count - 1, 8 do
    local parts = {}
    for k = i, math.min(i + 7, count - 1) do
      parts[#parts + 1] = string.format("%08X", u32(base + 4 * k))
    end
    print(string.format("[p117] %s+%04X %s", tag, 4 * i, table.concat(parts, " ")))
  end
end

local function tick()
  frames = frames + 1
  if frames < first or frames > last then return end
  local seg = u32(r2 + 0x484)
  local idx = u32(r2 + 0x488)
  local list = u32(r2 + 0x08)
  print(string.format("[p117] frame=%d seg=%08X idx=%08X list=%08X c=%08X h=%08X t=%08X",
    frames, seg, idx, list, u32(list + 0x18), u32(list + 0x100), u32(list + 0x104)))
  print(string.format("[p117] cam %08X %08X %08X",
    u32(r2 + 0x34), u32(u32(r2 + 0x34)), u32(u32(r2 + 0x34) + 8)))
  words("seg", seg, 0x10A8 / 4)
  words("idx", idx, 0x69)
  if frames == last then
    words("sin", u32(r2 + 0x38), 0x3000 / 4)
    words("st2C", u32(r2 + 0x2C), 8)
  end
end

emu.register_frame_done(tick, "p117")
