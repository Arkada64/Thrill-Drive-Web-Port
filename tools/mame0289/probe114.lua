-- probe114.lua: probe113 found 0xFF000000 words only inside the queue block `[r2+4]` at
-- 0x80250468-0x8025125c, in entries whose neighbouring words are 0x0C3FFF00 / 0x1C3FFF00. That is the
-- display-list work queue `0x80089148` dispatches, so the 0037 operands may be fields copied out of a
-- queue entry. This probe dumps that window as halfwords (the display list is halfword addressed) and
-- scans the same range for the operands themselves: 0xFF00, 0xFFC0, 0xC0C0.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 40
--                                        -autoboot_script probe114.lua

local mame = manager.machine
local sp = mame.devices[":maincpu"].spaces["program"]

local function u16(a)
  local ok, v = pcall(function() return sp:read_u16(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local r2 = 0x80247AA4
local frames = 0

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local function words(tag, base, length)
  for off = 0, length - 4, 4 do
    print(string.format("[p114] %s %08X = %08X", tag, base + off, u32(base + off)))
  end
end

local function halves(tag, base, length)
  for off = 0, length - 2, 2 do
    print(string.format("[p114] %s %08X = %04X", tag, base + off, u16(base + off)))
  end
end

emu.register_frame_done(function()
  frames = frames + 1
  if frames ~= 1800 then return end
  local g = u32(r2 + 4)
  print(string.format("[p114] f=1800 g=%08X g18=%02X head=%08X tail=%08X", g, u32(g + 0x18) & 0xFF,
    u32(g + 0x100), u32(g + 0x104)))
  words("QHEAD", 0x80250400, 0x100)
  halves("QHALF", 0x80250400, 0x100)
  for _, want in ipairs({ 0xFF00, 0xFFC0, 0xC0C0, 0x0C3F }) do
    local n, first = 0, nil
    for a = 0x80240000, 0x80280000 - 2, 2 do
      if u16(a) == want then
        n = n + 1
        first = first or a
      end
    end
    print(string.format("[p114] halfword %04X count=%d first=%s", want, n, first and string.format("%08X", first) or "-"))
  end
end, "p114")
