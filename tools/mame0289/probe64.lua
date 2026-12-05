-- probe64.lua: what draws the boot text?
--
-- A 14 s run recorded with -mngwrite (813 frames, 512x384) shows a black screen until about frame
-- 400, then white text - "GK713 NWK-LC SYSTEM Ver.K*B", "(C) 1998 KONAMI ALL RIGHTS RESERVED.",
-- "<RTC Check>" - with "RTC OK" added in green by frame 469, and black again from ~frame 520.
--
-- The PowerPC cannot reach the Voodoo (0 `lis 0x7A00` in the image), and the SHARC is not released
-- until somewhere between frame 400 and 700 (section 12), so text at frame 402 is most likely the
-- K037122 2D layer reading char RAM - the memory that boot step 5 clears and that 0x80050CE8 /
-- 0x80050C1C are supposed to fill with font glyphs.
--
-- This probe samples the 2D register file and the tile/char/palette windows at several frames across
-- the window where the text is visible, so the port knows what "layer on" looks like.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 20
--                                        -autoboot_script probe64.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local points = { 200, 300, 380, 410, 440, 470, 500, 540, 600, 700, 800, 900, 1000 }

local function rd16(a) local ok, v = pcall(function() return sp:read_u16(a & 0x7FFFFFFF) end) if ok and type(v) == "number" then return v end return nil end
local function rd32(a) local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end) if ok and type(v) == "number" then return v end return nil end

local function nonzero16(from, count)
  local n = 0
  for i = 0, count - 1 do
    local v = rd16(from + i * 2)
    if v and v ~= 0 then n = n + 1 end
  end
  return n
end

local function regs()
  local out = {}
  for off = 0, 0x1e, 2 do
    out[#out + 1] = string.format("%02X=%04X", off, rd16(0x74000000 + off) or 0)
  end
  return table.concat(out, " ")
end

local function dump(tag)
  print(string.format("[p64] %s f=%d regs: %s", tag, frames, regs()))
  print(string.format("[p64] %s tileNZ(first8k words)=%d charNZ(first8k words)=%d charBank=%04X",
    tag, nonzero16(0x74020000, 8192), nonzero16(0x74040000, 8192), rd16(0x74010032) or 0))
  local firstChar = {}
  for i = 0, 7 do firstChar[#firstChar + 1] = string.format("%04X", rd16(0x74040000 + i * 2) or 0) end
  local firstTile = {}
  for i = 0, 7 do firstTile[#firstTile + 1] = string.format("%04X", rd16(0x74020000 + i * 2) or 0) end
  print("[p64] " .. tag .. " char[0..7]=" .. table.concat(firstChar, " ") .. " tile[0..7]=" .. table.concat(firstTile, " "))
  -- the four 32-bit control words at 0x74038004 and the 0x74010062 word
  print(string.format("[p64] %s ctl 0x74038004=%08X 0x74038C04=%08X 0x74038404=%08X 0x74010062=%04X",
    tag, rd32(0x74038004) or 0, rd32(0x74038C04) or 0, rd32(0x74038404) or 0, rd16(0x74010062) or 0))
end

local function tick()
  frames = frames + 1
  for _, p in ipairs(points) do
    if frames == p then dump("p") end
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p64") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p64") end) end
print("[p64] hook ok=" .. tostring(hooked))
