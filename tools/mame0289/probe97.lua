-- probe97.lua: the pieces of 0x8000202C around the two static tables, read on every frame.
--
--   0x8000F908  reads global+0x3C and writes the list header at the cursor
--   0x8000EFCC  reads [r2+0x88]'s +0x18 and +0x1C (compared with 0x100 and 0xC0) and
--               [r2+0x24]'s byte (compared with 3, cleared when equal)
--   0x800090FC  calls 0x8000A948, which stores its argument at global+0x34A
--   0x80006500  toggles desc+0x24 bit 7 and desc+0x26 bit 8, then writes 0x780C0000 twice
--
-- So the observables are the comm register itself, the descriptor's two handshake bytes, the
-- commit flag at global+0x34A and the two pointer chains. Sampled every frame over the window
-- where the list header first appears (probe96: f594 onward).
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 14
--                                        -autoboot_script probe97.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end
local function u16(a)
  local ok, v = pcall(function() return sp:read_u16(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end
local function u8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end
local function inram(a)
  return a >= 0x80000000 and a < 0x80400000
end

local LO, HI = 588, 640
local frames = 0
local last = ""

local function tick()
  frames = frames + 1
  if frames < LO or frames > HI then return end
  local r2 = 0x80247AA4
  local g = u32(r2 + 4)
  local descp = u32(r2 + 8)
  local desc = inram(descp) and u32(descp) or 0
  local p88 = u32(r2 + 0x88)
  local p24 = u32(r2 + 0x24)
  local line = string.format(
    "[p97] f=%d comm=%08X d24=%02X d26=%04X g34A=%02X g3C=%08X p88=%08X w18=%08X w1C=%08X p24=%08X b24=%02X",
    frames, u32(0x780C0000), u8(desc + 0x24), u16(desc + 0x26), u8(g + 0x34a), u32(g + 0x3c),
    p88, inram(p88) and u32(p88 + 0x18) or 0, inram(p88) and u32(p88 + 0x1c) or 0,
    p24, inram(p24) and u8(p24) or 0)
  if line ~= last then
    print(line)
    last = line
  end
end
emu.register_frame_done(tick, "p97")
