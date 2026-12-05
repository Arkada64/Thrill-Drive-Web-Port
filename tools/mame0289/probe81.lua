-- probe81.lua: do the bit-bang helpers at 0x80043C2C / 0x80043E58 reach the sysreg (0x7D01xxxx)
-- or plain RAM (0x00000000..)? The ROM computes their base as `lis r0,0x7D00` + `addic rX,r0,0x2f70`,
-- so if the base is used the accesses land on 0x7D000003/0x7D010004 and RAM 0..8 stays untouched.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return -1
end

local function hex(a, n)
  local out = {}
  for i = 0, n - 1 do out[#out + 1] = string.format("%02X", u8(a + i) & 0xFF) end
  return table.concat(out)
end

local frames = 0
local marks = { 205, 420, 480, 485, 490, 500, 520, 600 }
local function tick()
  frames = frames + 1
  local m = false
  for _, f in ipairs(marks) do if f == frames then m = true end end
  if not m then return end
  print(string.format("[p81] f=%d ram0=%s ram3=%s status=%02X adc_w=%02X", frames,
    hex(0, 4), hex(3, 2), u8(0x7D000003), u8(0x7D010004)))
end
emu.register_frame_done(tick, "p81")
