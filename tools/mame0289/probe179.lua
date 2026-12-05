-- probe179: the LAN upload port 0x7D050000 — what it reads back, and the bytes the boot writes there.
--
-- 0x800000D8 is an indirect call: the expander 0x80053E08 takes (src, callback) and hands every
-- expanded byte to the callback. The LAN path's callback (0x800A88C0) waits for bit 3 of the low
-- nibble at 0x7D050000, writes the byte there, and stores 1 in the error cell if the wait times out
-- after 0x7D00 ticks. So the port's read-back value decides whether the boot's LAN check passes.
-- Write taps do fire on these ports (probe177), so this records the writes and the read-back.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe179.lua > run179.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local writes, shown = 0, 0
local function tap(offset, data, mask)
  writes = writes + 1
  if shown < 50 then
    shown = shown + 1
    print(string.format("[p179] w%d off=%02X data=%02X readback=%02X at=%02X",
      writes, offset & 0xFF, data & 0xFF, sp:read_u8(0x7D050000), sp:read_u8(0x7D050008)))
  end
  return data
end
pcall(function() sp:install_write_tap(0x7D050000, 0x7D0500FF, "p179w", tap) end)

local frames = 0
local last = nil
emu.register_frame_done(function()
  frames = frames + 1
  local v = sp:read_u8(0x7D050000)
  if frames >= 450 and frames <= 700 and v ~= last then
    print(string.format("[p179] f%d 0x7D050000=%02X 0x7D050004=%02X 0x7D050008=%02X pc=%08X",
      frames, v, sp:read_u8(0x7D050004), sp:read_u8(0x7D050008), cpu.state["PC"].value & 0xFFFFFFFF))
    last = v
  end
  if frames % 400 == 0 then print(string.format("[p179] f%d writes=%d port=%02X", frames, writes, v)) end
  if frames >= 2600 then
    print(string.format("[p179] done writes=%d port=%02X", writes, v))
    manager.machine:exit()
  end
end)
