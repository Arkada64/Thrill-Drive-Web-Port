-- probe80.lua: what the init call at 0x80002258 (0x80042E94) leaves behind.
--
-- 0x80042E94 calls 0x80043C2C (EEPROM/lamp bit-bang), then reads [r2+0x218] (the block 0x800474B8
-- fills at +0x80..+0x88), zeroes its first 0x20 bytes, builds five (+-abs) halfword pairs from
-- +0x80..+0x88, writes five sign bytes to global+0x54..+0x58 and a slope to block+0x36, and then
-- branches on global+0x11: 0x800432BC when it is 0, 0x80043388 when it is not.
--
-- This prints global+0x0E..0x11, global+0x54..0x58, and block 0x20..0x58, so the port's own output
-- can be compared with the machine's.
--
--   mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                     -autoboot_script probe80.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return 0
end

local function u8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return 0
end

local function hex(a, n)
  local out = {}
  for i = 0, n - 1 do out[#out + 1] = string.format("%02X", u8(a + i)) end
  return table.concat(out)
end

local BLOCK_POINTER = 0x80247AA4 + 0x218
local GLOBAL_POINTER = 0x80247AA4 + 0x04

local frames = 0
local marks = {}
for _, f in ipairs({ 205, 420, 470, 480, 485, 490, 500, 520 })
do
  marks[f] = true
end

local function tick()
  frames = frames + 1
  if not marks[frames] then return end
  local g = u32(GLOBAL_POINTER)
  local b = u32(BLOCK_POINTER)
  print(string.format("[p80] f=%d g=%08X b=%08X g0E=%s g54=%s", frames, g, b,
    hex(g + 0x0E, 6), hex(g + 0x54, 5)))
  print(string.format("[p80] f=%d block20=%s block30=%s block80=%s", frames,
    hex(b + 0x20, 0x10), hex(b + 0x30, 0x30), hex(b + 0x80, 0x0A)))
end

emu.register_frame_done(tick, "p80")
