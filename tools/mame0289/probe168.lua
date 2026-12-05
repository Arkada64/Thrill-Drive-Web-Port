-- probe168: does the ROM-board ID byte at 0x7D030000 change during boot?
--
-- The boot's board check (0x800A8A38) polls 0x7D030000 until its low nibble changes, up to 1000
-- passes, then turns byte 1 (0x7D030001) into per-socket flags. probe167 read FF FF at frame 120;
-- this samples both bytes every frame so the answer is not one snapshot.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 10 \
--     -autoboot_script probe168.lua > run168.log 2>&1

local sp = manager.machine.devices[":maincpu"].spaces["program"]
local frames = 0
local seen = {}
emu.register_frame_done(function()
  frames = frames + 1
  local a = sp:read_u8(0x7D030000)
  local b = sp:read_u8(0x7D030001)
  local k = string.format("%02x%02x", a, b)
  if not seen[k] then
    seen[k] = frames
    print(string.format("[p168] f%d 7D030000=%02x 7D030001=%02x", frames, a, b))
  end
  if frames % 100 == 0 then
    print(string.format("[p168] f%d value=%s", frames, k))
  end
  if frames >= 400 then
    local list = {}
    for k2, f in pairs(seen) do list[#list + 1] = k2 .. "@f" .. f end
    table.sort(list)
    print("[p168] distinct: " .. table.concat(list, " "))
    manager.machine:exit()
  end
end)
