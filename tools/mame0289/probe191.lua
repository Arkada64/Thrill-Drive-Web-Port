-- probe191: what the CG comm register at 0x780C0000-0x780C0003 does over the boot.
--
-- The 2D init's assert (0x8000A980 -> 0x8000590C -> 0x800062D0 holds -> 0x80004590) toggles bit 7
-- of the host command shadow at 0x80250330 and then compares it with the byte at 0x780C0003
-- (`lbz r5,-0x7EBD(r29)`, r29 = 0x780C7EC0). It only passes if the CG device shows the host's byte
-- back at the same lane. konppc is a device, so a write tap here fires (probe24 did this for
-- 0x78000000/0x780C0000). This records every write to the four lanes and the four bytes per frame.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe191.lua > run191.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local writes = 0
local function tap(offset, data, mask)
  writes = writes + 1
  if writes <= 60 then
    print(string.format("[p191] write#%d off=%02X data=%08X width=%08X", writes, offset & 0xF, data,
      mask & 0xFFFFFFFF))
  end
  return data
end
pcall(function() sp:install_write_tap(0x780C0000, 0x780C000F, "p191w", tap) end)

local frames = 0
local last = nil
emu.register_frame_done(function()
  frames = frames + 1
  local w = sp:read_u32(0x780C0000)
  local key = string.format("w=%08X b=%02X %02X %02X %02X", w,
    sp:read_u8(0x780C0000), sp:read_u8(0x780C0001), sp:read_u8(0x780C0002), sp:read_u8(0x780C0003))
  if frames % 50 == 0 or key ~= last then
    print(string.format("[p191] f%d pc=%08X %s writes=%d", frames,
      cpu.state["PC"].value & 0xFFFFFFFF, key, writes))
    last = key
  end
  if frames >= 800 then
    print(string.format("[p191] done writes=%d", writes))
    manager.machine:exit()
  end
end)
