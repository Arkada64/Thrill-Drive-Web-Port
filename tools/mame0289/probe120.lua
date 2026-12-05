-- probe120.lua: where do the `0021` position triples actually live?
--
-- probe119 dumped the six 0x30-byte descriptors at [r2+0x570] and the per-slot words at [r2+0x604]:
-- the descriptors are dispatch records (type 7, 3, 0x12, a small count) with no coordinates, and no
-- fixture triple appears in a +/-0x2000 window around them. So this scans the whole 4 MB program
-- space at frame 1500 for three consecutive words equal to the fixtures' object positions and dumps
-- the bytes around each hit.
--
-- Control: the same scan for a span vertex the port already reproduces (0x00040715's neighbour
-- 0x00040BF2/0x0000005C/0x0002BFD8) must land in the segment table at 0x8026F724 + i*0x28 + 0x2C.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe120.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local r2 = 0x80247AA4
local frames = 0

local function words(tag, base, count)
  for i = 0, count - 1, 8 do
    local parts = {}
    for k = i, math.min(i + 7, count - 1) do
      parts[#parts + 1] = string.format("%08X", u32(base + 4 * k))
    end
    print(string.format("[p120] %s+%04X %s", tag, 4 * i, table.concat(parts, " ")))
  end
end

local targets = {
  { name = "span0", x = 0x00040BF2, y = 0x0000005C, z = 0x0002BFD8 },
  { name = "obj0", x = 0x00040715, y = 0x0000006E, z = 0x0002BEF2 },
  { name = "obj1", x = 0x00040718, y = 0x00000069, z = 0x0002BEF2 },
  { name = "obj2", x = 0x00040714, y = 0x00000056, z = 0x0002BEF3 },
}

local function scan(t)
  local hits = {}
  for a = 0x80000000, 0x803FFFF4, 4 do
    if u32(a) == t.x and u32(a + 4) == t.y and u32(a + 8) == t.z then
      hits[#hits + 1] = a
      if #hits > 8 then break end
    end
  end
  return hits
end

local function tick()
  frames = frames + 1
  if frames ~= 1500 then return end
  print(string.format("[p120] frame=1500 seg=%08X objtab=%08X slots=%08X",
    u32(r2 + 0x484), u32(r2 + 0x570), u32(r2 + 0x604)))
  for _, t in ipairs(targets) do
    local hits = scan(t)
    print(string.format("[p120] scan %s %08X %08X %08X -> %d hits", t.name, t.x, t.y, t.z, #hits))
    for i, a in ipairs(hits) do
      print(string.format("[p120] hit %s #%d at %08X", t.name, i, a))
    end
    if #hits > 0 then
      words("around-" .. t.name, hits[1] - 0x40, 0x100 / 4)
    end
  end
end

emu.register_frame_done(tick, "p120")
