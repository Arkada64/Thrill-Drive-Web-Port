-- probe69.lua: who writes the text into tile RAM?
--
-- probe67 proved the boot text is the K037122 tile layer: 152 non-zero tilemap entries appear at
-- frame 368 and 14 more at frame 426, matching the recorded frames. This probe finds the PowerPC
-- routine that writes them.
--
-- Tile RAM is a device handler (k037122_device::sram_r/sram_w), so - unlike the DRC'd main RAM -
-- a write tap on it does fire (probe 68 proved that for the register window). The callback cannot
-- see the caller, so it samples the CPU's PC inside the tap: the store instruction is the
-- instruction after the caller returns, i.e. within a couple of instructions of the sampled PC, and
-- a handful of samples pins the block down exactly.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 13
--                                        -autoboot_script probe69.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local prg = cpu.state["PC"]

local frames = 0
local function pc()
  local ok, v = pcall(function() return prg.value end)
  if ok and type(v) == "number" then return v end
  return 0
end

local tileWrites = 0
local tileByPc = {}
local tileFirst = {}
local charWrites = 0
local charByPc = {}
local charFirst = {}
local charAfter380 = 0

local function bump(tbl, key)
  tbl[key] = (tbl[key] or 0) + 1
end

pcall(function()
  sp:install_write_tap(0x74020000, 0x7403ffff, "tile_ram", function(offset, data, mask)
    tileWrites = tileWrites + 1
    local p = pc()
    bump(tileByPc, p)
    if #tileFirst < 24 then
      tileFirst[#tileFirst + 1] = string.format("f%d %06X +%05X=%08X&%X", frames, p,
        offset - 0x74020000, data & 0xffffffff, mask)
    end
    return data
  end)
end)

pcall(function()
  sp:install_write_tap(0x74040000, 0x7407ffff, "char_ram", function(offset, data, mask)
    charWrites = charWrites + 1
    if frames > 380 then charAfter380 = charAfter380 + 1 end
    if frames <= 380 then
      local p = pc()
      bump(charByPc, p)
      if #charFirst < 24 then
        charFirst[#charFirst + 1] = string.format("f%d %06X +%06X=%08X&%X", frames, p,
          offset - 0x74040000, data & 0xffffffff, mask)
      end
    end
    return data
  end)
end)

local function top(tbl, n)
  local keys = {}
  for k in pairs(tbl) do keys[#keys + 1] = k end
  table.sort(keys, function(a, b) return tbl[a] > tbl[b] end)
  local out = {}
  for i = 1, math.min(n, #keys) do
    out[#out + 1] = string.format("%06X:%d", keys[i], tbl[keys[i]])
  end
  return table.concat(out, " ")
end

local function tick()
  frames = frames + 1
  if frames == 360 then
    print(string.format("[p69] @f360 tilewrites=%d charwrites=%d", tileWrites, charWrites))
  end
  if frames == 540 then
    print(string.format("[p69] totals: tilewrites=%d charwrites=%d charwritesAfterF380=%d",
      tileWrites, charWrites, charAfter380))
    print("[p69] tile writers by PC: " .. top(tileByPc, 8))
    print("[p69] char writers by PC (until f380): " .. top(charByPc, 8))
    print("[p69] first tile writes: " .. table.concat(tileFirst, " | "))
    print("[p69] first char writes: " .. table.concat(charFirst, " | "))
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p69") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p69") end) end
print("[p69] hook ok=" .. tostring(hooked))
