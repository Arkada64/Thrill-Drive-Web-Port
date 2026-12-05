-- probe86.lua: the LAN control bytes around the boot's handshake.
-- 0x8000D138 writes LANC1+0x20 (0x7D040020) twice and polls LANC1+0x40 (0x7D040040); 0x8000D0E0
-- configures LANC2+0x04..+0x1D. This reads those bytes per frame and prints every change, so the
-- port's model can be held to what the machine actually leaves behind.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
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
  if frames < 520 or frames > 700 then return end
  if frames % 2 ~= 0 then return end
  local line = string.format("[p86] f=%d l1_20=%s l1_40=%s l2_0c=%s l2_10=%s g08=%s",
    frames, hex(0x7D040020, 1), hex(0x7D040040, 1), hex(0x7D05000C, 1), hex(0x7D050010, 1),
    hex(0x80247AA4 + 4 + 8 > 0 and 0x80247AA4 + 4 + 0x00 or 0, 0))
  if line ~= last then print(line); last = line end
end
emu.register_frame_done(tick, "p86")
