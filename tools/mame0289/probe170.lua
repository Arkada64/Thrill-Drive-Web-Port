-- probe170: control for probe169 — does a tap on 0x7D030000 fire at all?
--
-- probe169 saw no bus access to the ROM-board port in 43 s of emulation. Before reading that as "the
-- machine never runs the check", prove the tap itself fires: this reads the port from the script and
-- reports whether the tap saw its own read (the same control the register-window taps needed).
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 8 \
--     -autoboot_script probe170.lua > run170.log 2>&1

local sp = manager.machine.devices[":maincpu"].spaces["program"]
local hits = 0
local tap = function(offset, data, mask) hits = hits + 1; return data end
pcall(function() sp:install_read_tap(0x7D030000, 0x7D030001, "p170a", tap) end)

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames == 60 then
    print(string.format("[p170] before=%d", hits))
    local v = sp:read_u8(0x7D030000)
    print(string.format("[p170] script read 0x7D030000 = %02x, tap hits now %d", v, hits))
    local v2 = sp:read_u16(0x7D030000)
    print(string.format("[p170] script read16 = %04x, tap hits now %d", v2, hits))
    local w = sp:read_u8(0x7D000002)
    print(string.format("[p170] control read 0x7D000002 = %02x, tap hits now %d", w, hits))
  end
  if frames >= 200 then
    print(string.format("[p170] done hits=%d", hits))
    manager.machine:exit()
  end
end)
