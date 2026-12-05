local mame = manager.machine
local calls = 0
local done = false
local function msg(s) print("[p6] " .. tostring(s)) end

emu.register_periodic(function()
  calls = calls + 1
  if done or calls < 400 then return end
  done = true
  local sp = mame.devices[":maincpu"].spaces["program"]
  local f = assert(io.open("dumps/ram.bin", "wb"))
  for base = 0x000000, 0x3FF000, 0x1000 do
    f:write(sp:read_range(base, base + 0x0fff, 8))
  end
  f:close()
  msg("wrote dumps/ram.bin")
  local ok1, a = pcall(function() return sp:read_range(0x7F000000, 0x7F00001F, 8) end)
  msg("rom@7F000000 ok=" .. tostring(ok1))
  local ok2, pc2 = pcall(function() return mame.devices[":maincpu"].state["PC"].value end)
  msg(string.format("maincpu PC at dump = %08X", ok2 and pc2 or 0))
end)
msg("probe6 armed")
