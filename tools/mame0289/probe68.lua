-- probe68.lua: what registers 0x20/0x24/0x28 hold when tile_draw runs.
--
-- The boot text is the tile layer (probe 67: tile RAM content and the recorded frames change at the
-- same frames), but the frame-end sample of register 0x20 is (-656, +3664) in 12.4, which together
-- with the documented -0x1000 origin adjustment would place the text at about (49, 35) - while the
-- capture has it at (9, 9) with 12-pixel-tall glyphs, i.e. a 1.5x zoom.
--
-- Register writes are device handler writes, not fastram, so a tap on the register window may
-- actually fire here even though taps on the DRC'd RAM ranges did not. If it does, this records
-- every write to 0x20-0x2B with its frame number, which gives the sequence the game programs each
-- frame and lets the port use the pre-draw values.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                                        -autoboot_script probe68.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local writes = 0
local byOffset = {}
local trace = {}

local function reg32(a)
  local ok, v = pcall(function() return sp:read_u32(a) end)
  if ok and type(v) == "number" then return v end
  return 0
end

pcall(function()
  sp:install_write_tap(0x74000000, 0x740000ff, "k037122_regs", function(offset, data, mask)
    writes = writes + 1
    local rel = offset - 0x74000000
    byOffset[rel] = (byOffset[rel] or 0) + 1
    if rel >= 0x20 and rel <= 0x2b and #trace < 60 then
      trace[#trace + 1] = string.format("f%d +%02X=%08X&%X", frames, rel, data, mask)
    end
    return data
  end)
end)

local function tick()
  frames = frames + 1
  if frames >= 360 and frames <= 500 and frames % 10 == 0 then
    print(string.format("[p68] f=%d 20=%08X 24=%08X 28=%08X 30=%08X 34=%08X writes=%d",
      frames, reg32(0x74000020), reg32(0x74000024), reg32(0x74000028),
      reg32(0x74000030), reg32(0x74000034), writes))
  end
  if frames == 560 then
    local keys = {}
    for k in pairs(byOffset) do keys[#keys + 1] = k end
    table.sort(keys)
    local parts = {}
    for _, k in ipairs(keys) do parts[#parts + 1] = string.format("%02X:%d", k, byOffset[k]) end
    print("[p68] total register writes=" .. writes .. " per offset: " .. table.concat(parts, " "))
    print("[p68] trace of 0x20-0x2B writes: " .. table.concat(trace, " "))
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p68") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p68") end) end
print("[p68] hook ok=" .. tostring(hooked))
