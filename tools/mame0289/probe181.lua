-- probe181: the LAN register block 0x7D050000-0x7D05001F over the boot, byte by byte.
--
-- The boot's own test at 0x800A8484 walks a 15-entry table (0x8023F330) of these addresses and
-- expects an incrementing pattern in them; the engine's read-back model fails it. This samples the
-- block at frames across the boot so the block's behaviour can be read off the machine directly.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe181.lua > run181.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 50 == 0 and frames <= 800 then
    local parts = {}
    for off = 0, 0x1F do
      parts[#parts + 1] = string.format("%02X", sp:read_u8(0x7D050000 + off))
    end
    print(string.format("[p181] f%d pc=%08X %s", frames, cpu.state["PC"].value & 0xFFFFFFFF, table.concat(parts, " ")))
  end
  if frames >= 800 then
    print("[p181] done")
    manager.machine:exit()
  end
end)
