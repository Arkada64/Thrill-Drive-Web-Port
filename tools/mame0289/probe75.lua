-- probe75.lua: who writes K037122 registers 0x00-0x1F?
--
-- probe 73 traced 0x20-0x3F and found one routine (0x80002CE4). The frame 420/460 dumps also carry
-- 0x00 = 0x02830027, 0x04 = 0x002D002F, 0x08 = 0x01AB0005, 0x0C = 0x000C0019, 0x14 = 0x000003FA,
-- written by something else. This records every store to 0x74000000-0x7400001F with its frame and PC.
--
--   mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                      -autoboot_script probe75.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local trace = {}
local total = 0
local perOffset = {}

local function pc()
  local ok, entry = pcall(function() return cpu.state["PC"] end)
  if ok and entry then
    local okv, value = pcall(function() return entry.value end)
    if okv and type(value) == "number" then return value end
  end
  return 0
end

local installed = pcall(function()
  sp:install_write_tap(0x74000000, 0x740000ff, "k037122_low", function(offset, data, mask)
    total = total + 1
    local rel = offset - 0x74000000
    if rel >= 0x00 and rel <= 0x1f then
      perOffset[rel] = (perOffset[rel] or 0) + 1
      if #trace < 200 then
        trace[#trace + 1] = string.format("f%d pc=%08X +%02X=%08X&%X", frames, pc(), rel, data, mask)
      end
    end
    return data
  end)
end)

local function tick()
  frames = frames + 1
  if frames == 560 then
    print("[p75] install ok=" .. tostring(installed) .. " total register writes=" .. total)
    local keys = {}
    for k in pairs(perOffset) do keys[#keys + 1] = k end
    table.sort(keys)
    local parts = {}
    for _, k in ipairs(keys) do parts[#parts + 1] = string.format("%02X:%d", k, perOffset[k]) end
    print("[p75] per offset: " .. table.concat(parts, " "))
    for _, line in ipairs(trace) do print("[p75] " .. line) end
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p75") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p75") end) end
print("[p75] hook ok=" .. tostring(hooked))
