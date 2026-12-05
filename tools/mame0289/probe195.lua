-- probe195: the CG handshake's own writes, with the PC that made each one, across the 2D init.
--
-- Read taps do not fire on this board (probe193), so the exchange can only be seen from the write side.
-- 0x80004590 writes the shadow (`stb r5,0x24(r3)` at 0x800045C4) before its wait, then writes lane 3
-- (`stb r5,-0x7EBD(r29)` at 0x80004614) only if its comparison passed, so the presence or absence of
-- those two stores says whether the exchange runs and which branch it takes. The CG init also writes
-- lane 0 (`sth r4,-0x7EC0(r26)` at 0x800063D4/0x800063E8) when its 0x380-iteration loop and its 0x7D00
-- wait are done. This logs every write to lane 0, to lane 3 and to the shadow byte, with frame, PC and
-- data, and samples lane 3, the shadow and the PC once a frame so the two sides can be paired.
--
-- Only the two comm taps can be trusted: RAM taps do not fire on this board (probe193 watched the same
-- shadow byte change under a read tap that never fired), so a silent shadow tap here means the shadow
-- is unobserved, not unwritten. The lane taps do fire - they catch the boot's 7 lane-0 writes.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe195.lua > run195.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local n = 0

local function log(tag, offset, data, mask)
  n = n + 1
  if n <= 120 and frames >= 470 then
    print(string.format("[p195] %s f%d pc=%08X off=%02X data=%08X mask=%08X shadow=%02X lane3=%02X",
      tag, frames, cpu.state["PC"].value & 0xFFFFFFFF, offset & 0xF, data, mask & 0xFFFFFFFF,
      sp:read_u8(0x80250330), sp:read_u8(0x780C0003)))
  end
  return data
end

-- Lane 0 (host command) and lane 3 (DSP ack) as separate taps, so a hit names the lane exactly.
pcall(function() sp:install_write_tap(0x780C0000, 0x780C0000, "p195l0", function(o, d, m) return log("W0", o, d, m) end) end)
pcall(function() sp:install_write_tap(0x780C0003, 0x780C0003, "p195l3", function(o, d, m) return log("W3", o, d, m) end) end)
pcall(function() sp:install_write_tap(0x80250330, 0x80250333, "p195sh", function(o, d, m) return log("WS", o, d, m) end) end)

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 480 and frames <= 600 then
    print(string.format("[p195] f%d pc=%08X lane=%08X shadow=%02X writes=%d",
      frames, cpu.state["PC"].value & 0xFFFFFFFF, sp:read_u32(0x780C0000),
      sp:read_u8(0x80250330), n))
  end
  if frames == 600 then
    print(string.format("[p195] done writes=%d", n))
    manager.machine:exit()
  end
end)
