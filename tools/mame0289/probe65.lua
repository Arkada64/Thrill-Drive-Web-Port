-- probe65.lua: the state behind the first visible frame.
--
-- probe64 showed the boot text screen correlates with tile RAM and char RAM being non-empty
-- (f300-470: 773 non-zero tile words, 3247 char words in the first 16 KB), then the 2D init clearing
-- both around f490 (tile 0, control words FFFE / 3E / 7FE appear) and black again. So the text is
-- the K037122 2D layer, and the port's first frame is a 2D frame - no Voodoo, no DSP.
--
-- This probe takes a full dump while the text is visible (f420): the register file, the control
-- words, the tilemap, the first char RAM words and the palette.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 20
--                                        -autoboot_script probe65.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local function rd16(a) local ok, v = pcall(function() return sp:read_u16(a & 0x7FFFFFFF) end) if ok and type(v) == "number" then return v end return nil end
local function rd32(a) local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end) if ok and type(v) == "number" then return v end return nil end

local function words(from, count, perLine)
  local lines = {}
  for row = 0, math.ceil(count / perLine) - 1 do
    local parts = {}
    for i = 0, perLine - 1 do
      local idx = row * perLine + i
      if idx < count then
        parts[#parts + 1] = string.format("%04X", rd16(from + idx * 2) or 0)
      end
    end
    lines[#lines + 1] = string.format("%06X: %s", from + row * perLine * 2, table.concat(parts, " "))
  end
  return lines
end

local function regs()
  local lines = {}
  for row = 0, 15 do
    local parts = {}
    for i = 0, 3 do
      local off = (row * 4 + i) * 4
      parts[#parts + 1] = string.format("%02X=%08X", off, rd32(0x74000000 + off) or 0)
    end
    lines[#lines + 1] = table.concat(parts, " ")
  end
  return lines
end

local function dump(tag)
  print("[p65] ===== " .. tag .. " at f=" .. frames)
  for _, l in ipairs(regs()) do print("[p65] reg " .. l) end
  print(string.format("[p65] ctl 8004=%08X 8404=%08X 8804=%08X 8C04=%08X 9004=%08X",
    rd32(0x74038004) or 0, rd32(0x74038404) or 0, rd32(0x74038804) or 0,
    rd32(0x74038C04) or 0, rd32(0x74039004) or 0))
  for _, l in ipairs(words(0x74038000, 16, 8)) do print("[p65] ctlw " .. l) end
  for _, l in ipairs(words(0x74020000, 128, 16)) do print("[p65] tile " .. l) end
  for _, l in ipairs(words(0x74040000, 128, 16)) do print("[p65] char " .. l) end
  for _, l in ipairs(words(0x74010000, 64, 16)) do print("[p65] pal  " .. l) end
  -- data the layer descriptors point at, if the register file has them
  print(string.format("[p65] 74010040..=%08X %08X %08X %08X", rd32(0x74010040) or 0, rd32(0x74010044) or 0,
    rd32(0x74010048) or 0, rd32(0x7401004C) or 0))
end

local function tick()
  frames = frames + 1
  if frames == 420 then dump("text visible") end
  if frames == 620 then dump("after 2D re-init") end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p65") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p65") end) end
print("[p65] hook ok=" .. tostring(hooked))
