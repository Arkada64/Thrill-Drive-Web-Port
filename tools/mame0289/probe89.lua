-- probe89.lua: the cabinet table behind global+0x50..0x52.
-- 0x800531F4 walks 8 slots of 0x10 bytes at [r2+0x62C]. Each slot holds a dword pointer at +0 and
-- the two bytes it copies to global+0x51/+0x50 at +4/+5; the pointer's first 7 bytes are compared
-- against a signature the caller passes in r3. This dumps the table, its entries, and the global
-- bytes the match leaves at frames 420-700.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end
local function u8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or -1
end
local function hex(a, n)
  local t = {}
  for i = 0, n - 1 do t[#t + 1] = string.format("%02X", u8(a + i) & 0xFF) end
  return table.concat(t)
end

local function dumpTable(tag)
  local table = u32(0x80247AA4 + 0x62C)
  print(string.format("[p89] %s table=%08X g50=%s g51=%s g52=%s", tag, table,
    hex(0x80247AA4 + 0x04 + 0x00, 0) .. "", "", ""))
  for i = 0, 7 do
    local slot = table + i * 0x10
    local ptr = u32(slot)
    print(string.format("[p89] %s slot%d at=%08X ptr=%08X extra=%s entry=%s", tag, i, slot, ptr,
      hex(slot + 4, 4), (ptr >= 0x80000000 and ptr < 0x80400000) and hex(ptr, 8) or '--'))
  end
end

local frames = 0
local shot = false
local function tick()
  frames = frames + 1
  if frames == 440 and not shot then
    shot = true
    local g = u32(0x80247AA4 + 0x04)
    print(string.format("[p89] f=440 global=%08X g50=%s g51=%s g52=%s g53=%s",
      g, hex(g + 0x50, 1), hex(g + 0x51, 1), hex(g + 0x52, 1), hex(g + 0x53, 1)))
    dumpTable('f440')
  end
  if frames == 700 then
    local g = u32(0x80247AA4 + 0x04)
    print(string.format("[p89] f=700 global=%08X g50=%s g51=%s g52=%s g53=%s",
      g, hex(g + 0x50, 1), hex(g + 0x51, 1), hex(g + 0x52, 1), hex(g + 0x53, 1)))
  end
end
emu.register_frame_done(tick, "p89")
