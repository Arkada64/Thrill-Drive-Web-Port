-- probe103.lua: the inputs of the 0026/0056 span records, at the frame the fixture came from.
--
-- The fixture is frame 1500's list. The span records' r30, r9 and tail come from the object's
-- record in [r2+0x570] (six 0x30-byte slots) and the static tables, so this dumps both at the same
-- frame: the six records, the per-slot words at [r2+0x604], and [r2+0x38]'s pair table.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 40
--                                        -autoboot_script probe103.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local r2 = 0x80247AA4
local frames = 0

local function hex(addr, count)
  local parts = {}
  for i = 0, count - 1 do parts[#parts + 1] = string.format("%08X", u32(addr + 4 * i)) end
  return table.concat(parts, " ")
end

local function tick()
  frames = frames + 1
  if frames ~= 1500 then return end
  local table = u32(r2 + 0x570)
  print(string.format("[p103] table=%08X slots=%08X", table, u32(r2 + 0x574)))
  for slot = 0, 5 do
    print(string.format("[p103] rec%d %s", slot, hex(table + 0x30 * slot, 12)))
  end
  local per = u32(r2 + 0x604)
  print(string.format("[p103] perslot=%08X %s", per, hex(per, 6)))
  local g = u32(r2 + 0x38)
  print(string.format("[p103] lha=%08X %s", g, hex(g, 8)))
  print(string.format("[p103] g18=%08X g1C=%08X g20=%08X g2AC=%08X",
    u32(r2 + 0x18), u32(r2 + 0x1C), u32(r2 + 0x20), u32(r2 + 0x2AC)))
end
emu.register_frame_done(tick, "p103")
