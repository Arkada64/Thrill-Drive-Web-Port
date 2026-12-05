-- probe188: the M48T58 bytes the boot checksums, at 0x7D020000.
--
-- The init's check at 0x800A6FE8 is `0x800465F0(r1+0x40)` - a 16-byte block copy from 0x7D020000
-- - followed by `0x800466F4`, which sums seven 16-bit words of that copy and compares the
-- complement with the word at +0xE. A bad sum takes the fatal `b .` at 0x800A7020. The engine now
-- loads its Timekeeper image into a window based at 0x7D010000, so this measures what the machine
-- actually presents at the address the boot reads.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe188.lua > run188.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local last = nil
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 20 == 0 and frames <= 800 then
    local parts = {}
    for off = 0, 0x1F do parts[#parts + 1] = string.format("%02X", sp:read_u8(0x7D020000 + off)) end
    local line = table.concat(parts, " ")
    if line ~= last then
      print(string.format("[p188] f%d %s", frames, line))
      last = line
    end
  end
  if frames >= 800 then
    print("[p188] done")
    manager.machine:exit()
  end
end)
