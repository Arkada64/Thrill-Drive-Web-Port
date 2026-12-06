-- probe224: the CG state block the per-frame handler tests before it reaches the mailbox.
--
-- The handler at 0x80000500 dispatches into 0x8000202C, which compares the counter at [r31+0x30] (r31 =
-- 0x80250004) and the halfword at [r31+2] before it calls the mailbox predicate at 0x80002084. This samples
-- that block per frame so the engine's copy of it can be compared directly.
--
-- Result: the machine holds 00000001 00000000 FFFF0010 CC0000C0 at 0x80250000-0x8025000F, the same four
-- words the engine has at its first interrupt. (`[r31+2]` is zero and the counter's low bit alternates, so
-- the handler does reach 0x80002084 on even frames.) The counter tap beside it counts only a handful of
-- writes over the whole run where the value moves once per frame, so RAM taps are as blind here as the
-- mailbox ones - its numbers are not evidence, the sampled words are.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe224.lua > run224.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local tapped = 0

-- Taps only accept the masked mirror (0x7FFFFFFF), like the RAM and program taps of probe212.
sp:install_write_tap(0x00250034, 0x00250037, "cg_counter", function(offset, data, mask)
  if (mask & 0xFF000000) ~= 0 then tapped = tapped + 1 end
end)

emu.register_frame_done(function()
  frames = frames + 1
  if frames < 596 then return end
  if frames <= 612 then
    local words = {}
    for i = 0, 3 do words[#words + 1] = string.format("%08X", sp:read_u32(0x00250000 + i * 4)) end
    print(string.format("[p224] f%d state=%s counter=%08X tapped=%d", frames, table.concat(words, " "),
      sp:read_u32(0x00250034), tapped))
  end
  if frames > 612 then manager.machine:exit() end
end)
