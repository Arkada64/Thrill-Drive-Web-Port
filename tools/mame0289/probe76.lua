-- probe76.lua: what the CG handover actually writes.
--
-- 0x80006720 (the init call at 0x80002294) stores the CG control byte twice at 0x80006738 and
-- 0x8000674C, and clears K037122 register 0x12 at 0x80006744. The sysreg window 0x7D010000 is a
-- device handler, so a tap there should fire the way the 0x7400xxxx taps did in probes 68/73/75.
-- This records every write to 0x7D010000-0x7D0100FF with frame and PC, so the two stores and their
-- values are measured rather than inferred from the disassembly.
--
--   mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                      -autoboot_script probe76.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local trace = {}
local total = 0

local function pc()
  local ok, entry = pcall(function() return cpu.state["PC"] end)
  if ok and entry then
    local okv, value = pcall(function() return entry.value end)
    if okv and type(value) == "number" then return value end
  end
  return 0
end

local installed = pcall(function()
  sp:install_write_tap(0x7d010000, 0x7d0100ff, "sysreg_7d0100", function(offset, data, mask)
    total = total + 1
    -- The range also sees unrelated traffic from firmware at 0xFF000000, which floods the tap
    -- (396 721 writes in the first run). Only the game's own code is interesting here.
    local here = pc()
    if here >= 0x80000000 and here < 0x80200000 and #trace < 60 then
      trace[#trace + 1] = string.format("f%d pc=%08X +%02X=%02X&%X", frames, here, offset - 0x7d010000, data, mask)
    end
    return data
  end)
end)

local function tick()
  frames = frames + 1
  if frames == 560 then
    print("[p76] install ok=" .. tostring(installed) .. " total writes=" .. total)
    for _, line in ipairs(trace) do print("[p76] " .. line) end
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p76") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p76") end) end
print("[p76] hook ok=" .. tostring(hooked))
