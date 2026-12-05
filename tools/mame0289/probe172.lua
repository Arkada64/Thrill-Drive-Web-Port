-- probe172: where is the machine's CPU at each frame, and does it ever reach 0x800022B4?
--
-- probe171's fetch taps fired but every register read came back nil, so its register dump proved
-- nothing. This enumerates the CPU device state names first (so later probes can address them
-- correctly) and then follows pc over the whole boot.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe172.lua > run172.log 2>&1

local cpu = manager.machine.devices[":maincpu"]

local names = {}
pcall(function()
  for k, v in pairs(cpu.state) do
    names[#names + 1] = k .. ":" .. tostring(v)
  end
end)
table.sort(names)
print("[p172] state fields: " .. table.concat(names, " "))
print("[p172] items: " .. tostring(#cpu.state.items))

local function pcOf()
  local ok, v = pcall(function() return cpu.state["pc"].value end)
  if ok and v ~= nil then return v end
  ok, v = pcall(function() return cpu.state["PC"].value end)
  if ok and v ~= nil then return v end
  ok, v = pcall(function() return cpu.state["curpc"].value end)
  if ok and v ~= nil then return v end
  return nil
end

local frames = 0
local lastPc = nil
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 100 == 0 then
    local pc = pcOf()
    local s = "nil"
    if pc then s = string.format("%08X", pc & 0xFFFFFFFF) end
    if s ~= lastPc or frames % 1000 == 0 then
      print(string.format("[p172] f%d pc=%s", frames, s))
      lastPc = s
    end
  end
  if frames >= 2600 then
    print("[p172] done")
    manager.machine:exit()
  end
end)
