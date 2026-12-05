-- probe88.lua: the two global-block fields the init call at 0x80002284 clears.
-- 0x800891C4 is `lwz r3,4(r2)` / `li r0,0` / `stw r0,0x3C(r3)` / `stb r0,0x18(r3)` / `blr`, so the
-- only evidence is the machine's own bytes either side of the call. +0x2C and +0x13 are logged too:
-- the frame dispatcher at 0x800891E8 branches on +0x2C and 0x8008A78C clears +0x13.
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
local frames, last = 0, ""
local function tick()
  frames = frames + 1
  if frames < 480 or frames > 700 then return end
  if frames % 2 ~= 0 then return end
  local g = u32(0x80247AA4 + 0x04)
  local line = string.format("[p88] f=%d g+18=%02X g+3C=%08X g+2C=%08X g+13=%02X",
    frames, u8(g + 0x18), u32(g + 0x3c), u32(g + 0x2c), u8(g + 0x13))
  if line ~= last then print(line); last = line end
end
emu.register_frame_done(tick, "p88")
