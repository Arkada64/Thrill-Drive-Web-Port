-- probe184: the table 0x800A8484 walks.
--
-- The routine takes its table from [r2+0xD0C] (r2 = 0x80247AA4 at boot, so 0x802487B0) and walks 15
-- eight-byte {pointer, code} entries, writing r29+i into every entry whose pointer is live. probe183
-- saw the machine write nothing into 0x7D050000-0x7D05001F beyond the firmware upload, so this reads
-- the pointer and the first entries over the boot to see which table the machine is really walking.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe184.lua > run184.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 50 == 0 and frames >= 150 then
    local base = sp:read_u32(0x802487B0)
    local parts = {}
    for i = 0, 15 do
      parts[#parts + 1] = string.format("%08X:%X", sp:read_u32(base + i * 8),
        (sp:read_u32(base + i * 8 + 4) & 0xFF))
    end
    print(string.format("[p184] f%d pc=%08X [r2+d0c]=%08X %s", frames,
      cpu.state["PC"].value & 0xFFFFFFFF, base, table.concat(parts, " ")))
  end
  if frames >= 700 then
    print("[p184] done")
    manager.machine:exit()
  end
end)
