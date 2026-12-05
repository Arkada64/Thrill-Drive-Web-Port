-- probe77.lua: the CG control byte over the boot.
--
-- 0x80006720 (init call at 0x80002294, frame ~213) stores [global+0x0B] & 0xCF and then the byte
-- again to 0x7D010007, and 0x80050A28 (the 2D init) stores [global+0x0B] & 0xFE there too. The
-- 4 MB dump at frame 420 holds 0xC0 at that byte, so this prints it at a few frames to see when it
-- becomes 0xC0 - before or after the handover.
--
--   mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                      -autoboot_script probe77.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function r2()
  local ok, entry = pcall(function() return cpu.state["R2"] end)
  if ok and entry then
    local okv, value = pcall(function() return entry.value end)
    if okv and type(value) == "number" then return value end
  end
  return nil
end

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return 0
end

local frames = 0
local marks = { [150] = true, [200] = true, [210] = true, [213] = true, [215] = true, [300] = true, [420] = true, [500] = true }

local function tick()
  frames = frames + 1
  if not marks[frames] then return end
  local r = r2()
  if not r then
    print(string.format("[p77] f=%d r2 unavailable", frames))
    return
  end
  local g = u32(r + 0x04)
  print(string.format("[p77] f=%d global=%08X +08=%02X +0B=%02X +0C=%02X +0D=%02X",
    frames, g, (u32(g + 0x08) >> 24) & 0xFF, (u32(g + 0x08) >> 16) & 0xFF,
    (u32(g + 0x08) >> 8) & 0xFF, u32(g + 0x08) & 0xFF))
end

local hooked = pcall(function() emu.register_frame_done(tick, "p77") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p77") end) end
print("[p77] hook ok=" .. tostring(hooked))
