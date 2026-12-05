-- probe202: what the host's 14-bit compare at 0x800064B8 is actually comparing.
--
-- Program-space taps do not fire on this driver (probe193/195/201 all count zero), so the block is
-- sampled at every frame boundary instead: the init zeroes 0x78000000 at 0x8000635C, has 0x80002A44
-- fill it at 0x80006380, then sums 0x1500 halfwords into r23 at 0x80006390-0x800063C8 and compares
-- r23 & 0x3FFF with the two lane-3 bytes at 0x800064B8. Printing the sum with the PC per frame shows
-- the value r23 held at that point (the sum is read-only here, so sampling cannot disturb it - unlike
-- probe182's read-clears-flag case on the LAN block).
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe202.lua > run202.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]
local frames = 0

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 480 and frames <= 620 then
    local s = 0
    for i = 0, 0x14FF do
      s = (s + sp:read_u16(0x78000000 + i * 2)) & 0xFFFFFFFF
    end
    print(string.format("[p202] f%d pc=%08X lane=%08X sum=%08X sum14=%04X",
      frames, cpu.state["PC"].value & 0xFFFFFFFF, sp:read_u32(0x780C0000), s, s & 0x3FFF))
  end
  if frames == 620 then manager.machine:exit() end
end)
