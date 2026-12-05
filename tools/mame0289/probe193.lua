-- probe193: where the host shadow at 0x80250330 really lives, and whether this boot reads it or lane 3.
--
-- probe192 sampled the shadow through *(0x80247AAC)+0x24, which is the engine's r2; on the machine that
-- pointer read landed somewhere else (all 0xFF), so the shadow value was never actually measured. This
-- samples 0x80250330 directly, shows the descriptor pointer the routine uses, and taps both the shadow
-- byte and the comm register for reads so it is visible whether 0x80004590 reaches its compare at all
-- (its 0x800045B0 `lbz 0x24(r3)` reads the shadow, 0x800045F4 reads lane 3).
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe193.lua > run193.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local cmr, cmw, shr = 0, 0, 0

local function cmerge(offset, data, mask)
  cmr = cmr + 1
  if cmr <= 40 then
    print(string.format("[p193] CR f%d off=%02X data=%02X pc=%08X", frames, offset & 0xF, data & 0xFF,
      cpu.state["PC"].value & 0xFFFFFFFF))
  end
  return data
end
local function cmege(offset, data, mask)
  cmw = cmw + 1
  if cmw <= 40 then
    print(string.format("[p193] CW f%d off=%02X data=%08X mask=%08X pc=%08X", frames, offset & 0xF, data,
      mask & 0xFFFFFFFF, cpu.state["PC"].value & 0xFFFFFFFF))
  end
  return data
end
local function srd(offset, data, mask)
  shr = shr + 1
  if shr <= 60 then
    print(string.format("[p193] SR f%d pc=%08X data=%02X", frames, cpu.state["PC"].value & 0xFFFFFFFF,
      data & 0xFF))
  end
  return data
end

pcall(function() sp:install_read_tap(0x780C0000, 0x780C000F, "p193cr", cmerge) end)
pcall(function() sp:install_write_tap(0x780C0000, 0x780C000F, "p193cw", cmege) end)
-- 0x80250330 is the shadow; 0x8025030C the descriptor pointer the code loads from *(r2+8).
pcall(function() sp:install_read_tap(0x80250330, 0x80250333, "p193sr", srd) end)

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 470 and frames <= 545 and frames % 2 == 0 then
    print(string.format(
      "[p193] f%d pc=%08X lane=%08X shadow=%02X d0C=%08X d24=%08X cr=%d cw=%d sr=%d",
      frames, cpu.state["PC"].value & 0xFFFFFFFF, sp:read_u32(0x780C0000),
      sp:read_u8(0x80250330), sp:read_u32(0x8025030C), sp:read_u8(0x80250330 + 0x24),
      cmr, cmw, shr))
  end
  if frames == 545 then
    print(string.format("[p193] done cr=%d cw=%d sr=%d", cmr, cmw, shr))
    manager.machine:exit()
  end
end)
