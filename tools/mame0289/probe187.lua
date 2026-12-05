-- probe187: the DSW byte at 0x7D000004 and the flag byte it produces at 0x80250014.
--
-- The boot's init calls 0x800A6B28 at 0x800021A4. That routine reads 0x7D000004 (sysreg offset 4,
-- which hornet.cpp's sysreg_r dispatches to the DSW), inverts bit 7 through
--   lbz r4,-0x2F7C(r4) / subfic r0,r4,-1 / rlwinm r4,r0,28,0xF / mtcrf 1,r4 / blt cr7
-- and stores the result at [r2+4]+0x10 = 0x80250014. That byte is the argument the POST's LAN
-- self-test is forked on at 0x800A7284 (`cntlzw` / `rlwinm r3,r3,27,0x07FFFFFF`), so it decides
-- whether the machine runs the full register loop at 0x800A8484 or only sends the second packet.
--
-- This samples both through the CPU's space across the boot: the assert happens once, at init.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe187.lua > run187.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local lastDsw, lastFlag = nil, nil
emu.register_frame_done(function()
  frames = frames + 1
  local dsw = sp:read_u8(0x7D000004)
  local flag = sp:read_u8(0x80250014)
  if dsw ~= lastDsw or flag ~= lastFlag then
    print(string.format("[p187] f%d pc=%08X dsw=%02X flag=%02X", frames,
      cpu.state["PC"].value & 0xFFFFFFFF, dsw, flag))
    lastDsw, lastFlag = dsw, flag
  end
  if frames >= 900 then
    print(string.format("[p187] done f%d dsw=%02X flag=%02X", frames, dsw, flag))
    manager.machine:exit()
  end
end)
