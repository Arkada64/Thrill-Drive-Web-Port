-- probe74.lua: what the 2D register block reads its scroll from.
--
-- 0x80002CE4 writes 0x30 = 0xEA2A, 0x34 = 0xC8, 0x2C = 0, 0x24 = 0x1000, 0x28 = 0x10000000 as
-- literals, and takes 0x20/0x22 from [[r2+0x0C]+0x20] and [[r2+0x0C]+0x24]. 0x8000481C (the refresh
-- the console makes on every message, from 0x8005422C) reads the same two fields. This probe prints
-- the pointer and those fields over the boot so the source values and their timing are known.
--
--   mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                      -autoboot_script probe74.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function reg(name)
  for _, key in ipairs({ name, "GPR" .. name:sub(2), "ppc." .. name:lower() }) do
    local ok, entry = pcall(function() return cpu.state[key] end)
    if ok and entry then
      local okv, value = pcall(function() return entry.value end)
      if okv and type(value) == "number" then return value end
    end
  end
  return nil
end

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return 0
end

local frames = 0
local marks = { [100] = true, [200] = true, [210] = true, [213] = true, [214] = true, [220] = true, [300] = true, [460] = true }

local function tick()
  frames = frames + 1
  local r2 = reg("R2")
  if marks[frames] then
    if not r2 then
      print(string.format("[p74] f=%d r2 unavailable", frames))
      return
    end
    local p = u32(r2 + 0x0C)
    local g = u32(r2 + 0x04)
    print(string.format(
      "[p74] f=%d r2=%08X [r2+0C]=%08X [r2+04]=%08X  cfg+20=%08X cfg+24=%08X  global+330=%08X global+332=%08X global+20=%08X global+24=%08X",
      frames, r2, p, g, u32(p + 0x20), u32(p + 0x24), u32(g + 0x330), u32(g + 0x332), u32(g + 0x20), u32(g + 0x24)))
    if frames == 213 then
      local words = {}
      for i = 0, 15 do words[#words + 1] = string.format("+%02X=%08X", i * 4, u32(p + i * 4)) end
      print("[p74] cfg struct: " .. table.concat(words, " "))
    end
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p74") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p74") end) end
print("[p74] hook ok=" .. tostring(hooked))
