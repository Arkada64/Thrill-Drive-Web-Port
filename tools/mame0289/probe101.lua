-- probe101.lua: does the display list ever grow past the 32-byte header?
--
-- probe100 dumped the list on frames 600-700 and found exactly the 16 halfwords 0x8000202C writes
-- itself, with the cursor parked at 0x78000020. §19.5 reported cursors up to 0x780036xx on a longer
-- run, so this watches the same cursor for 45 seconds - to frame ~2600 - and dumps the list at four
-- late frames, to see when (and whether) the game starts filling it.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe101.lua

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

local r2 = 0x80247AA4
local frames = 0
local longest = 0
local longestAt = 0
local DUMP = { [1200] = true, [1800] = true, [2400] = true, [2600] = true }

local function listLength()
  local desc = u32(u32(r2 + 8))
  if desc < 0x80000000 or desc >= 0x80400000 then return 0, 0 end
  local cursor = u32(desc + 0x18)
  if cursor < 0x78000000 or cursor > 0x78010000 then return cursor, 0 end
  return cursor, cursor - 0x78000000
end

local function tick()
  frames = frames + 1
  local cursor, length = listLength()
  if length > longest then longest, longestAt = length, frames end
  if frames % 100 == 0 then
    print(string.format("[p101] f=%d ctr=%08X cursor=%08X len=%04X longest=%04X@%d g2=%04X g34=%08X",
      frames, u32(u32(r2 + 4) + 0x30), cursor, length, longest, longestAt,
      u16(u32(r2 + 4) + 0x02), u32(u32(r2 + 4) + 0x34)))
  end
  if DUMP[frames] then
    local bytes = {}
    for off = 0, math.min(length, 0x200) - 2, 2 do
      bytes[#bytes + 1] = string.format("%04X", u16(0x78000000 + off))
    end
    print(string.format("[p101] f=%d LIST(%04X) %s", frames, length, table.concat(bytes, " ")))
  end
end
emu.register_frame_done(tick, "p101")
