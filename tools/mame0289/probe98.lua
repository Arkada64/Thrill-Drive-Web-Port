-- probe98.lua: the first 32 bytes of the display list, as the host leaves them.
--
-- probe96 showed the cursor landing on 0x78000020 on the frames where 0x8000202C builds a list, and
-- the first four words reading 00020003 010000C0 010000C0 FE45FE45. This reads the whole 0x20 bytes
-- so the port can be compared against the full header (0x8000F908, 0xE bytes from +2) plus the
-- record 0x80008F9C appends (0x10 bytes from +0x10).
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 14
--                                        -autoboot_script probe98.lua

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
local function inram(a)
  return a >= 0x80000000 and a < 0x80400000
end

local LO, HI = 590, 604
local frames = 0

local function tick()
  frames = frames + 1
  if frames < LO or frames > HI then return end
  local r2 = 0x80247AA4
  local g = u32(r2 + 4)
  local descp = u32(r2 + 8)
  local desc = inram(descp) and u32(descp) or 0
  local cursor = inram(desc) and u32(desc + 0x18) or 0
  local words = {}
  for i = 0, 7 do words[#words + 1] = string.format("%08X", u32(0x78000000 + i * 4)) end
  print(string.format("[p98] f=%d ctr=%08X cur=%08X d10=%08X w=%s",
    frames, u32(g + 0x30), cursor, inram(desc) and u32(desc + 0x10) or 0, table.concat(words, " ")))
end
emu.register_frame_done(tick, "p98")
