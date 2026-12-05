-- probe162: the byte the boot's 2D-ready poll reads, and whether it ever changes.
--
-- boot-handshake §2 says the loop at 0x800A7130 tests bit 3 of 0x7D000002, and §3 says MAME's IN2
-- leaves bit 3 set. The engine's own execution of that loop disagrees: `rlwinm r4,r4,28,0x0F`
-- followed by `mtcrf 1,r4` lands the byte's bit 4 on CR7.SO, so bit 3 cannot be what the branch
-- tests. This probe measures the byte as the machine sees it, so the stub value and the bit are
-- both decided by measurement instead of by reading the mnemonic.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 20 \
--     -autoboot_script probe162.lua > run162.log 2>&1

local frame = 0
local last = -1

local function port2()
  local cpu = manager.machine.devices[":maincpu"]
  local space = cpu.spaces["program"]
  return space:read_u8(0x7D000002)
end

emu.register_frame_done(function()
  frame = frame + 1
  local b = port2()
  if b ~= last or frame % 100 == 0 then
    print(string.format("[p162] f%d port2=%02X bits3=%d bit4=%d", frame, b,
      (b >> 3) & 1, (b >> 4) & 1))
    last = b
  end
  if frame >= 700 then
    print("[p162] done")
    manager.machine:exit()
  end
end, "probe162")
