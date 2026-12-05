-- probe91.lua: what 0x800282D0 leaves behind (and when it is cleared).
-- The routine writes global+0x330..0x33A, 0x74000020..0x2A, and two RAM structs at [r2+0x30C] and
-- [r2+0x318]; it also stores [r2+0x2B8] into [r2+0x2B0] and [r2+0x2B4]. The RAM dump after boot
-- holds zeros in all of the RAM targets, so this checks the frames to see whether the values exist
-- at all during the run and when they are overwritten.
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
local function u16(a)
  local lo = u8(a) & 0xFF
  local hi = u8(a + 1) & 0xFF
  return (hi << 8) | lo
end
local function h16(a, n)
  local t = {}
  for i = 0, n - 1 do t[#t + 1] = string.format("%04X", u16(a + i * 2)) end
  return table.concat(t, " ")
end

local wanted = { 200, 300, 400, 420, 440, 460, 520, 600, 700 }
local next_at = 1
local frames = 0
local function tick()
  frames = frames + 1
  if next_at > #wanted or frames ~= wanted[next_at] then return end
  next_at = next_at + 1
  local r2 = 0x80247AA4
  local g = u32(r2 + 0x04)
  local a = u32(r2 + 0x2A4)
  local c = u32(r2 + 0x30C)
  local d = u32(r2 + 0x318)
  print(string.format("[p91] f=%d global=%08X a=%08X c=%08X d=%08X", frames, g, a, c, d))
  print(string.format("[p91] f=%d global+0x330 %s", frames, h16(g + 0x330, 6)))
  print(string.format("[p91] f=%d regs 0x20-0x2A %s", frames, h16(0x74000020, 6)))
  print(string.format("[p91] f=%d regs 0x30-0x36 %s", frames, h16(0x74000030, 4)))
  print(string.format("[p91] f=%d a+0x00 %s", frames, h16(a, 0x15)))
  print(string.format("[p91] f=%d c+0x00 %s", frames, h16(c, 0x0A)))
  print(string.format("[p91] f=%d d+0x00 %s", frames, h16(d, 0x0A)))
  print(string.format("[p91] f=%d 0x8025EC24 %s 0x8025EC28 %s 0x8025EC2C %s", frames,
    hex(0x8025EC24, 4), hex(0x8025EC28, 4), hex(0x8025EC2C, 4)))
end
emu.register_frame_done(tick, "p91")
