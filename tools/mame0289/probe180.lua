-- probe180: what does the machine's 0x800A8484 return, and what is r31 at the LAN check group?
--
-- The LAN checks (0x30/0x31/0x32) test bits 0-2 of r31, which is
--   r31 = (first 0x800A8740 result == 0 ? 0x800A8484() : 0xFF) | second 0x800A8740 result
-- (0x800A8988-0x800A89C0). In the engine both LAN routines now return 0 and 0x800A8484 returns 7,
-- which fails all three checks; this reads the machine's own values at the instruction after each
-- call. Fetch taps fire on cold fetches (probe165/171) and the state fields are upper case (probe172).
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe180.lua > run180.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function get(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok and v ~= nil then return v & 0xFFFFFFFF end
  return nil
end
local function hx(v) if v == nil then return "nil" end return string.format("%08X", v) end

local function tapAt(name, addr)
  local hits = 0
  local fn = function(offset, data, mask)
    hits = hits + 1
    print(string.format("[p180] %s hit%d pc=%s r3=%s r31=%s r26=%s cr=%s",
      name, hits, hx(get("PC")), hx(get("R3")), hx(get("R31")), hx(get("R26")), hx(get("CR"))))
    return data
  end
  pcall(function() sp:install_read_tap(addr, addr + 3, name, fn) end)
end

tapAt("after_8484", 0x000A89A0)
tapAt("after_or", 0x000A89C4)
tapAt("lan_check_30", 0x000A89DC)

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 1600 then
    print("[p180] done")
    manager.machine:exit()
  end
end)
