-- probe87.lua: the selector the init call at 0x8000226C branches on.
-- 0x800A6AF4 reads global+0x51 ([r2+4] + 0x51) and tail-calls 0x8004C414 when it is 1 or 2.
-- This prints the global block's pointer plus that byte, global+0x59..+0x5F and +0x50..+0x58,
-- so the port's branch can be held to the machine's.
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
local frames, last = 0, ""
local function tick()
  frames = frames + 1
  if frames < 200 or frames > 700 then return end
  if frames % 20 ~= 0 then return end
  local g = u32(0x80247AA4 + 0x04)
  local line = string.format("[p87] f=%d global=%08X +50=%s +51=%s +59=%s",
    frames, g, hex(g + 0x50, 1), hex(g + 0x51, 1), hex(g + 0x59, 7))
  if line ~= last then print(line); last = line end
end
emu.register_frame_done(tick, "p87")
