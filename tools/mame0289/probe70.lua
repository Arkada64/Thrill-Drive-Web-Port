-- probe70.lua: where do the 152 tilemap entries come from?
--
-- probe69 tapped 0x74020000-0x7403FFFF (tile RAM) and saw 1024 dwords at frame 213 - the four CLUT
-- banks 0x80053A28 builds - and nothing else, yet tile RAM holds 152 text entries from frame 368
-- and the port reproduces the captured frame from them exactly. So the writer is not reaching tile
-- RAM through that window. This probe taps the whole CG window in 64 KB steps to see which subrange
-- the boot does write, and records the console context struct at [r2+0x60C] that 0x80053A28 and
-- 0x80053EF0 use for their cursors.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 13
--                                        -autoboot_script probe70.lua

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
local function rd(a)
  local ok, v = pcall(function() return sp:read_u32(a) end)
  if ok and type(v) == "number" then return v end
  return -1
end

local byRegion = {}
local tileMapWrites = {}
local tileMapCount = 0

for region = 0, 15 do
  local base = 0x74000000 + region * 0x10000
  pcall(function()
    sp:install_write_tap(base, base + 0xffff, "cg_" .. region, function(offset, data, mask)
      local key = region
      byRegion[key] = (byRegion[key] or 0) + 1
      local rel = offset - 0x74000000
      -- tile RAM holds the CLUT in its first 0x1000 and the tilemap at 0x8000
      if rel >= 0x8000 and rel < 0x10000 then
        tileMapCount = tileMapCount + 1
        if #tileMapWrites < 20 then
          tileMapWrites[#tileMapWrites + 1] = string.format("f%d %06X +%04X=%08X", frames, pc(), rel, data & 0xffffffff)
        end
      end
      return data
    end)
  end)
end

local function tick()
  frames = frames + 1
  if frames == 352 or frames == 368 or frames == 430 then
    print(string.format("[p70] f%d tilemapWrites=%d ctx=%08X ctx00=%08X 04=%08X 08=%08X 0C=%08X 10=%08X 14=%08X 18=%08X 20=%08X",
      frames, tileMapCount, rd(0x80247AA4 - 0x80247AA4 + 0x1000), 0, 0, 0, 0, 0, 0, 0, 0))
    local r2 = 0
    pcall(function() r2 = cpu.state["GPR" .. 2].value end)
    if r2 == 0 then r2 = 0x80247AA4 end
    local ctx = rd(r2 + 0x60c)
    print(string.format("[p70]   r2=%08X [r2+60C]=%08X table61C=%08X 614=%08X 618=%08X 620=%08X",
      r2, ctx, rd(r2 + 0x61c), rd(r2 + 0x614), rd(r2 + 0x618), rd(r2 + 0x620)))
    if ctx ~= 0xffffffff and ctx < 0x80200000 then
      local parts = {}
      for i = 0, 0x28, 4 do parts[#parts + 1] = string.format("%02X:%08X", i, rd(ctx + i)) end
      print("[p70]   ctx: " .. table.concat(parts, " "))
    end
  end
  if frames == 540 then
    local parts = {}
    for region = 0, 15 do
      if byRegion[region] then parts[#parts + 1] = string.format("%Xxxxx:%d", region, byRegion[region]) end
    end
    print("[p70] cg window writes by 64K: " .. table.concat(parts, " "))
    print("[p70] first tilemap-area writes: " .. table.concat(tileMapWrites, " | "))
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p70") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p70") end) end
print("[p70] hook ok=" .. tostring(hooked))
