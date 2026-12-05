-- probe189: the port-2 byte as a CPU read sees it, across the boot.
--
-- The poll at 0x800A7130 and the wait at 0x800A71D8 read the same register twice with opposite
-- conditions: `bnso cr7` leaves the poll when CR7.SO is clear, and `bnso cr7` at 0x800A722C waits
-- for it to become set. `rlwinm r4,r4,28,0xF` + `mtcrf 1,r4` puts the byte's **bit 4** in CR7.SO, so
-- the machine must see bit 4 low and then high. probe162 sampled the `:IN2` ioport object, which is
-- not necessarily what the address space returns, so this reads the byte through the CPU's own space
-- once per frame and prints every change.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe189.lua > run189.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local last = nil
emu.register_frame_done(function()
  frames = frames + 1
  local b2 = sp:read_u8(0x7D000002)
  local b3 = sp:read_u8(0x7D000003)
  local led = sp:read_u16(0x7D010000)
  local key = string.format("in2=%02X in3=%02X led=%04X", b2, b3, led)
  if key ~= last then
    print(string.format("[p189] f%d pc=%08X %s", frames, cpu.state["PC"].value & 0xFFFFFFFF, key))
    last = key
  end
  if frames >= 800 then
    print("[p189] done")
    manager.machine:exit()
  end
end)
