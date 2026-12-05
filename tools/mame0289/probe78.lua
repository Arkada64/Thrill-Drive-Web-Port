-- probe78.lua: the screen record 0x8004E2D4 fills, over the boot.
--
-- 0x80002254 (init call, frame ~210) passes six bytes of the global block, +0x60..+0x65, to
-- 0x8004E2D4, which fills the 0x28-byte record at [r2+0x564] = 0x803009FC and returns without
-- touching any device. The 4 MB dump at frame 420 has zeros in both places, so this prints both at
-- frames around the call to see whether the record is filled and then cleared, or never filled.
--
--   mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                      -autoboot_script probe78.lua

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

local function u8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return 0
end

local function hex(a, n)
  local out = {}
  for i = 0, n - 1 do out[#out + 1] = string.format("%02X", u8(a + i)) end
  return table.concat(out)
end

local frames = 0
local marks = { [205] = true, [300] = true, [420] = true, [440] = true, [455] = true, [460] = true,
                [465] = true, [470] = true, [475] = true, [480] = true, [490] = true, [500] = true,
                [520] = true, [560] = true, [600] = true, [640] = true }

local function tick()
  frames = frames + 1
  if not marks[frames] then return end
  local r = r2()
  if not r then
    print(string.format("[p78] f=%d r2 unavailable", frames))
    return
  end
  local g = u32(r + 0x04)
  local rec = u32(r + 0x564)
  print(string.format("[p78] f=%d global+60=%s record=%08X %s",
    frames, hex(g + 0x60, 11), rec, hex(rec, 0x28)))
end

local hooked = pcall(function() emu.register_frame_done(tick, "p78") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p78") end) end
print("[p78] hook ok=" .. tostring(hooked))
