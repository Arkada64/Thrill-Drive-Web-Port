-- probe183: what the board's non-echo registers return while the self-test is running.
--
-- 0x800A8484 writes r29+i into the code-0 entries of 0x8023F330 and compares the read-back, but it
-- never writes the code-3/4/6 entries (offsets 5, 6, 9) and still expects values there: offset 6 must
-- equal (r29+3) & 0x7F, and offset 9 must carry a low nibble equal to its code. The firmware upload
-- only ever writes offset 0, so a write to offset 1 marks the start of the test; from inside that tap
-- we read offsets 5, 6 and 9 as the CPU will see them. Reading offset 0 is avoided (probe182 showed
-- such a read consumes the transfer flag). probe181 sampled these once per 50 frames and only ever
-- saw the rest state, so only a per-access read can catch the test.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe183.lua > run183.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local writes, testWrites = 0, 0
local function tap(offset, data, mask)
  writes = writes + 1
  local off = offset & 0xFF
  if off ~= 0 then
    testWrites = testWrites + 1
    if testWrites <= 40 then
      print(string.format("[p183] test#%d off=%02X data=%02X  o5=%02X o6=%02X o9=%02X o1b=%02X o1c=%02X",
        testWrites, off, data & 0xFF,
        sp:read_u8(0x7D050005), sp:read_u8(0x7D050006), sp:read_u8(0x7D050009),
        sp:read_u8(0x7D05001B), sp:read_u8(0x7D05001C)))
    end
  end
  return data
end
pcall(function() sp:install_write_tap(0x7D050000, 0x7D0500FF, "p183w", tap) end)

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 100 == 0 then
    print(string.format("[p183] f%d writes=%d testWrites=%d pc=%08X", frames, writes, testWrites,
      cpu.state["PC"].value & 0xFFFFFFFF))
  end
  if frames >= 700 then
    print(string.format("[p183] done writes=%d testWrites=%d", writes, testWrites))
    manager.machine:exit()
  end
end)
