-- probe223: lane-3 reads seen by a program-space read tap, counted from reset so the tap itself is checked
-- against the boot's CG upload (thousands of reads) before its main-loop count means anything.
local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]
local frames, reads = 0, 0
sp:install_read_tap(0x780C0000, 0x780C0003, "cg_mailbox_read", function(offset, data, mask)
  if (mask & 0xFF) ~= 0 then reads = reads + 1 end
end)
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 50 == 0 and frames <= 650 then print(string.format("[p223] f%d total lane-3 reads = %d", frames, reads)) end
  if frames == 650 then manager.machine:exit() end
end)
