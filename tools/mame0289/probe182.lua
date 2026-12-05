-- probe182: per-access read-back of the LAN register block during the boot's own self-test.
--
-- 0x800A8484 walks the fifteen-entry table at 0x8023F330, writing r29+i into each address of
-- 0x7D050000-0x7D05001F and comparing the read-back, so frame sampling (probe181) cannot see the
-- semantics. Write taps do fire on these ports (probe177/179), so this records every write with the
-- value the same address returns immediately afterwards. The first ~29,490 writes are the firmware
-- upload (offset 0 only); the rest are the self-test, whose accesses are printed here.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe182.lua > run182.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local writes = 0
local shownTest = 0
local function tap(offset, data, mask)
  writes = writes + 1
  local off = offset & 0xFF
  local pre = sp:read_u8(0x7D050000 + off)
  if writes > 28000 and shownTest < 90 then
    shownTest = shownTest + 1
    print(string.format("[p182] t%d off=%02X wrote=%02X preRead=%02X postRead=%02X",
      writes, off, data & 0xFF, pre, sp:read_u8(0x7D050000 + off)))
  end
  return data
end
pcall(function() sp:install_write_tap(0x7D050000, 0x7D0500FF, "p182w", tap) end)

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 100 == 0 then
    local parts = {}
    for off = 0, 0x1F do parts[#parts + 1] = string.format("%02X", sp:read_u8(0x7D050000 + off)) end
    print(string.format("[p182] f%d writes=%d pc=%08X %s", frames, writes,
      cpu.state["PC"].value & 0xFFFFFFFF, table.concat(parts, " ")))
  end
  if frames >= 700 then
    print(string.format("[p182] done writes=%d", writes))
    manager.machine:exit()
  end
end)
