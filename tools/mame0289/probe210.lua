-- probe210: the parameter window's 16 words before, during and after the self-test.
--
-- probe209 found 0x03500004 = 0xE2000000 and 0x0350000F = 0xE2 at frame 500, i.e. the 0x0F writes do
-- land in the SHARC's data space; by 0x80003E34's checks (0x80003F4C-0x80003FEC) the first read must be
-- 0x0001121A and the second 0x0400 in its high half. This prints every word of the window (read_u32 at
-- 0x03500000 + i, low half = word i) at the frames around the test, so the pre-test contents, the
-- writes and the final state are all visible.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe210.lua > run210.log 2>&1

local dsp = manager.machine.devices[":dsp1"]
local dm = dsp.spaces["data"]

local frames = 0

local function word(i)
  local ok, v = pcall(function() return dm:read_u32(0x03500000 + i) end)
  if ok then return string.format("%04X", v & 0xFFFF) end
  return "????"
end

local function line()
  local out = {}
  for i = 0, 0x10 do out[#out + 1] = word(i) end
  return table.concat(out, " ")
end

emu.register_frame_done(function()
  frames = frames + 1
  local wanted = frames == 470 or frames == 480 or frames == 485 or frames == 488
    or (frames >= 490 and frames <= 510) or frames == 515 or frames == 520
    or frames == 533 or frames == 545 or frames == 600
  if wanted then
    print(string.format("[p210] f%d words 0x03500000-0x03500010: %s", frames, line()))
  end
  if frames == 612 then manager.machine:exit() end
end)
