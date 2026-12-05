-- probe194: the global flag byte that decides whether the CG init runs at all.
--
-- 0x8000590C's first test is `lbz r5,0xB(r5)` where r5 = *(r2+4), then `andi. r5,r5,0xC0`;
-- its `bne 0x80005990` (at 0x8000597C) only runs the CG init when bits 6-7 of that byte are set,
-- and otherwise the routine returns 1 (`li r3,1` at 0x80005984), which is what fails the assert at
-- 0x8000A980. The engine returns 1 there, so it holds zero in that byte. This reads the pointer at
-- 0x80247AA8, the block it points at, that byte, and the other globals the same routine loads, so the
-- machine's value is measured rather than assumed.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe194.lua > run194.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames < 470 or frames > 500 then return end
  if frames % 2 == 1 then return end
  local p4 = sp:read_u32(0x80247AA8)
  local p8 = sp:read_u32(0x80247AAC)
  local flag, ptr = 0, 0
  if p4 >= 0x80000000 and p4 < 0x803FFFFF then flag = sp:read_u8(p4 + 0x0B) end
  if p8 >= 0x80000000 and p8 < 0x803FFFFF then ptr = sp:read_u32(p8) end
  print(string.format(
    "[p194] f%d pc=%08X p4=%08X p8=%08X flag=%02X flagC0=%d blk=%08X w10=%08X w14=%08X w18=%08X w1C=%08X sb=%02X lane3=%02X",
    frames, cpu.state["PC"].value & 0xFFFFFFFF, p4, p8, flag, flag & 0xC0,
    ptr, ptr < 0x80000000 and 0 or sp:read_u32(ptr + 0x10),
    ptr < 0x80000000 and 0 or sp:read_u32(ptr + 0x14),
    ptr < 0x80000000 and 0 or sp:read_u32(ptr + 0x18),
    ptr < 0x80000000 and 0 or sp:read_u32(ptr + 0x1C),
    ptr < 0x80000000 and 0 or sp:read_u8(ptr + 0x24),
    sp:read_u8(0x780C0003)))
  if frames == 500 then
    manager.machine:exit()
  end
end)
