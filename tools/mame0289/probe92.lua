-- probe92.lua: when 0x800282D0's RAM stores exist, frame by frame around 520-610.
-- probe 91 sampled every 20-100 frames and never saw [r2+0x2A4] or [r2+0x318] non-zero, though
-- global+0x330 moved to the routine's values between 520 and 600. This walks the window one frame at
-- a time, and also watches [r2+0x2B4], the pointer 0x800283A8 copies into.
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
local function h16(a, n)
  local t = {}
  for i = 0, n - 1 do
    local lo = u8(a + i * 2) & 0xFF
    local hi = u8(a + i * 2 + 1) & 0xFF
    t[#t + 1] = string.format("%04X", (hi << 8) | lo)
  end
  return table.concat(t, " ")
end
local r2 = 0x80247AA4
local frames = 0
local last = ""
local function tick()
  frames = frames + 1
  if frames < 500 or frames > 620 then return end
  local g = u32(r2 + 0x04)
  local a = u32(r2 + 0x2A4)
  local d = u32(r2 + 0x318)
  local b = u32(r2 + 0x2B4)
  local line = string.format(
    "g330 %s | a %08X %s | d %08X %s | b %08X %s",
    h16(g + 0x330, 6), a, h16(a, 0x16), d, h16(d, 0x0A),
    b, (b >= 0x80000000 and b < 0x80400000) and string.format("%08X", u32(b)) or "--")
  if line ~= last then
    last = line
    print(string.format("[p92] f=%d %s", frames, line))
  end
end
emu.register_frame_done(tick, "p92")
