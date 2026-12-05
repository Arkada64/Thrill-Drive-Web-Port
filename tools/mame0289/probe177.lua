-- probe177: can a write tap see the LAN-board serial port at 0x7D010004, and what does the LAN data
-- port at 0x7D040040 return right after each clock?
--
-- probe170 showed a read tap on 0x7D030000 never fires (not even for the script's own read), so read
-- taps cannot see these 403-internal ports. If a write tap on 0x7D010000-0x7D0100FF does fire, the
-- clock/data protocol of the transfer at 0x800A8740 can be measured directly; this reports the first
-- writes with the value the data port returns for each.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe177.lua > run177.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local writes = 0
local shown = 0
local function tap(offset, data, mask)
  writes = writes + 1
  if shown < 60 then
    shown = shown + 1
    local v = sp:read_u8(0x7D040040)
    print(string.format("[p177] w%d off=%02X data=%02X -> data_port=%02X", writes, offset & 0xFF, data & 0xFF, v))
  end
  return data
end
pcall(function() sp:install_write_tap(0x7D010000, 0x7D0100FF, "p177w", tap) end)

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 300 == 0 then print(string.format("[p177] f%d writes=%d", frames, writes)) end
  if frames >= 1200 then
    print(string.format("[p177] done writes=%d", writes))
    manager.machine:exit()
  end
end)
