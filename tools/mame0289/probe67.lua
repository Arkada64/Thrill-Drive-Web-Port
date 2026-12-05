-- probe67.lua: does the text appear when tile RAM gets its content?
--
-- The port's K037122 renderer, fed MAME's own f420 state, draws zero opaque pixels - so either the
-- glyph decode is wrong, or the boot text is not the tile layer at all. The timings separate those:
-- if tile RAM already holds the text tiles before the screen shows text, the layer is not the
-- source; if they arrive at the same frame, it is.
--
-- Samples every 10 frames: nonzero tile entries at the tilemap base (0x74028000), nonzero char
-- bytes in the first 64 KB, and the first four tile entries.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                                        -autoboot_script probe67.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local function rd8(a) local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end) if ok and type(v) == "number" then return v end return 0 end
local function rd32(a) local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end) if ok and type(v) == "number" then return v end return 0 end

local function stats()
  local entries = 0
  for i = 0, 16383 do
    if rd32(0x74028000 + i * 4) ~= 0 then entries = entries + 1 end
  end
  local charBytes = 0
  for i = 0, 0xffff do
    if rd8(0x74040000 + i) ~= 0 then charBytes = charBytes + 1 end
  end
  local e = {}
  for i = 0, 3 do e[#e + 1] = string.format("%08X", rd32(0x74028000 + i * 4)) end
  local row1 = {}
  for i = 0, 7 do row1[#row1 + 1] = string.format("%08X", rd32(0x74028000 + 256 * 4 + i * 4)) end
  return string.format("entries=%d charNZ=%d first=[%s] row1=[%s]", entries, charBytes,
    table.concat(e, " "), table.concat(row1, " "))
end

local function tick()
  frames = frames + 1
  if frames >= 300 and frames % 10 == 0 and frames <= 520 then
    print(string.format("[p67] f=%d %s", frames, stats()))
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p67") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p67") end) end
print("[p67] hook ok=" .. tostring(hooked))
