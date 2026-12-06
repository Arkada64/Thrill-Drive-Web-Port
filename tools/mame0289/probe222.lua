-- probe222: the CG mailbox byte once the main loop is running.
--
-- The main loop's send path polls 0x800065B0 until the mailbox byte (0x780C0003) matches the tag the guest
-- keeps at [channel+0x24] in bits 6-7. The engine's copy reads a stale 0x80 there while the guest's tag is
-- 0x00, so the poll never leaves. This samples both bytes per frame, and installs a write tap on the word
-- to try to catch who stores it.
--
-- Result: the byte does alternate across frames (80, 00, 00, 80 ...), so something moves it after the boot,
-- but the tap reports no writes at all - and probe223 shows the same tap reporting nothing even through the
-- boot's upload, when the byte is read thousands of times. Every tap over this region is blind on this
-- driver, so the tap column proves nothing here: the alternation is measured, its author is not.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe222.lua > run222.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local writes = 0

-- A tap has to start on a 32-bit boundary, so it covers the word and a lane-3 store is its low byte.
sp:install_write_tap(0x780C0000, 0x780C0003, "cg_mailbox", function(offset, data, mask)
  if (mask & 0xFF) ~= 0 then writes = writes + 1 end
end)

local function m8(a) return sp:read_u8(a & 0x7FFFFFFF) end
local function m32(a) return sp:read_u32(a & 0x7FFFFFFF) & 0xFFFFFFFF end

emu.register_frame_done(function()
  frames = frames + 1
  if frames < 600 or frames > 610 then
    if frames > 610 then
      print(string.format("[p222] %d tapped writes to 0x780C0003 in the window", writes))
      manager.machine:exit()
    end
    return
  end
  local channel = m32(m32(0x80247AAC)) -- [[r2+8]], the CG channel struct
  local lane3 = m8(0x780C0003)
  local tag = m8(channel + 0x24)
  print(string.format("[p222] f%d lane3=%02X tag=%02X differ=%02X writes=%d", frames, lane3, tag,
    (lane3 ~ tag) & 0xC0, writes))
end)
