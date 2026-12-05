-- probe102.lua: one full late-frame display list, plus the state 0x80089148 dispatches on.
--
-- probe101 showed the list growing from the 0x20-byte header to 0x2F40 bytes by frame 2600. This
-- dumps frame 1800's list in full (0x368E bytes) so the port can be compared byte for byte, and
-- samples what the frame's own queue dispatch reads: global+0x18 (`0x80089148` branches on it),
-- global+0x13 (cleared by 0x8008A78C) and the work queue's head/tail at +0x100/+0x104.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 40
--                                        -autoboot_script probe102.lua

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

local r2 = 0x80247AA4
local frames = 0
local DUMP = { [1500] = true, [1800] = true }
local SAMPLE = { [600] = true, [900] = true, [1200] = true, [1500] = true, [1800] = true, [2100] = true, [2400] = true }

local function listLength()
  local desc = u32(u32(r2 + 8))
  if desc < 0x80000000 or desc >= 0x80400000 then return 0, 0 end
  local cursor = u32(desc + 0x18)
  if cursor < 0x78000000 or cursor > 0x78010000 then return cursor, 0 end
  return cursor, cursor - 0x78000000
end

local function tick()
  frames = frames + 1
  local g = u32(r2 + 4)
  if SAMPLE[frames] then
    local cursor, length = listLength()
    print(string.format("[p102] f=%d g18=%02X g13=%02X head=%08X tail=%08X ctr=%08X cursor=%08X len=%04X",
      frames, u8(g + 0x18), u8(g + 0x13), u32(g + 0x100), u32(g + 0x104), u32(g + 0x30), cursor, length))
  end
  if DUMP[frames] then
    local cursor, length = listLength()
    local parts = {}
    for off = 0, length - 2, 2 do parts[#parts + 1] = string.format("%04X", u16(0x78000000 + off)) end
    print(string.format("[p102] f=%d FULL(%04X) %s", frames, length, table.concat(parts, " ")))
  end
end
emu.register_frame_done(tick, "p102")
