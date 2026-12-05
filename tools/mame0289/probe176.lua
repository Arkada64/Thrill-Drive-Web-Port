-- probe176: what does the machine's bus return at the LAN-board serial ports 0x7D010000 and 0x7D040040?
--
-- The boot's LAN-board check (0x800A8740) clocks a command out through 0x7D010004 and polls a nibble
-- at 0x7D040040; with a nibble that never shows EQ set the routine gives up after 1000 tries and
-- returns 3, which is what makes checks 0x30/0x31/0x32 fail in the engine (probe173 shows the
-- machine passes them). This samples both windows so the port can be modelled from measurement.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe176.lua > run176.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames == 200 or frames == 900 or frames == 3000 then
    local parts = {}
    for _, base in ipairs({ 0x7D010000, 0x7D040000, 0x7D040040 }) do
      for off = 0, 0x10, 1 do
        parts[#parts + 1] = string.format("%08X=%02X", base + off, sp:read_u8(base + off))
      end
    end
    print(string.format("[p176] f%d %s", frames, table.concat(parts, " ")))
  end
  if frames >= 3100 then
    print("[p176] done")
    manager.machine:exit()
  end
end)
