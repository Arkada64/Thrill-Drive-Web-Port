-- probe73.lua: who writes the K037122 registers at frame 213?
--
-- probe 68 proved the register window 0x74000000-0x740000FF takes write taps and that the boot loads
-- 0x20/0x24/0x28/0x30/0x34 before the text screen. What it did not record is *where* those stores
-- are, which is what this probe adds: every write to 0x20-0x3F is printed with the frame number and
-- the CPU's PC, so the storing routine can be disassembled and ported.
--
--   mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                      -autoboot_script probe73.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local trace = {}
local total = 0

local function pc()
  for _, name in ipairs({ "PC", "CURPC", "ppc.pc" }) do
    local ok, entry = pcall(function() return cpu.state[name] end)
    if ok and entry and entry.value then
      local v = 0
      local okv, val = pcall(function() return entry.value end)
      if okv and type(val) == "number" then v = val end
      if v ~= 0 then return v end
    end
  end
  return 0
end

local installed = pcall(function()
  sp:install_write_tap(0x74000000, 0x740000ff, "k037122_regs", function(offset, data, mask)
    total = total + 1
    local rel = offset - 0x74000000
    if rel >= 0x20 and rel <= 0x3f and #trace < 120 then
      trace[#trace + 1] = string.format("f%d pc=%08X +%02X=%08X&%X", frames, pc(), rel, data, mask)
    end
    return data
  end)
end)

local function tick()
  frames = frames + 1
  if frames == 560 then
    print("[p73] install ok=" .. tostring(installed) .. " total register writes=" .. total)
    for _, line in ipairs(trace) do print("[p73] " .. line) end
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p73") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p73") end) end
print("[p73] hook ok=" .. tostring(hooked))
