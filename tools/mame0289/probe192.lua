-- probe192: the host command shadow at 0x80250330 beside lane 3 at 0x780C0003, during the handshake.
--
-- probe191 showed lane 3 moving (0x82 0xEC 0x80 0x00) while the host made no write to it, so lane 3
-- is driven by the CG board's DSP. What probe191 did not sample is the host's own shadow byte, which
-- 0x80004590 toggles (bit 7) and then compares with lane 3 (`cmpl r3,r5` at 0x80004624). Without the
-- shadow at the same instant the comparison cannot be checked. This records both per frame across
-- the 2D init, every lane-3 read and write with the PC that made it, and every read of the shadow so
-- the handshake's own reads are visible.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe192.lua > run192.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local reads, writes, shadowReads = 0, 0, 0

-- The shadow is *(*(r2+8)+0x24); r2 is the image's own 0x80247AA4, but reading it from the CPU keeps
-- the probe right even if the pointer moves.
local function shadowAddr()
  local p = sp:read_u32(0x80247AAC)
  if p < 0x80000000 or p > 0x803FFFFF then return nil end
  return p + 0x24
end

local function rtap(offset, data, mask)
  reads = reads + 1
  if reads <= 60 then
    local sh = shadowAddr()
    print(string.format("[p192] R f%d off=%02X data=%02X mask=%08X pc=%08X shadow=%s",
      frames, offset & 0xF, data & 0xFF, mask & 0xFFFFFFFF, cpu.state["PC"].value & 0xFFFFFFFF,
      sh and string.format("%02X", sp:read_u8(sh)) or "--"))
  end
  return data
end

local function wtap(offset, data, mask)
  writes = writes + 1
  if writes <= 60 then
    local sh = shadowAddr()
    print(string.format("[p192] W f%d off=%02X data=%08X mask=%08X pc=%08X shadow=%s",
      frames, offset & 0xF, data, mask & 0xFFFFFFFF, cpu.state["PC"].value & 0xFFFFFFFF,
      sh and string.format("%02X", sp:read_u8(sh)) or "--"))
  end
  return data
end

pcall(function() sp:install_read_tap(0x780C0000, 0x780C000F, "p192r", rtap) end)
pcall(function() sp:install_write_tap(0x780C0000, 0x780C000F, "p192w", wtap) end)

-- The handshake's own accesses to the shadow: 0x800045B0/0x8000461C read it, 0x800045C4 writes it,
-- and 0x800062EC-0x80006310 copies it. Recording the PC says which of those the machine actually runs.
local function strace(offset, data, mask)
  shadowReads = shadowReads + 1
  if shadowReads <= 60 and frames >= 460 and frames <= 560 then
    print(string.format("[p192] S f%d pc=%08X data=%02X mask=%08X", frames,
      cpu.state["PC"].value & 0xFFFFFFFF, data & 0xFF, mask & 0xFFFFFFFF))
  end
  return data
end
local sh = shadowAddr()
if sh then pcall(function() sp:install_read_tap(sh, sh, "p192s", strace) end) end

emu.register_frame_done(function()
  frames = frames + 1
  local s = shadowAddr()
  if frames >= 480 and frames <= 548 then
    print(string.format(
      "[p192] f%d pc=%08X lane=%08X b=%02X %02X %02X %02X shadow=%s reads=%d writes=%d shreads=%d",
      frames, cpu.state["PC"].value & 0xFFFFFFFF, sp:read_u32(0x780C0000),
      sp:read_u8(0x780C0000), sp:read_u8(0x780C0001), sp:read_u8(0x780C0002), sp:read_u8(0x780C0003),
      s and string.format("%02X ctx=%02X %02X %02X %02X", sp:read_u8(s),
        sp:read_u8(s & 0xFFFFFFFC), sp:read_u8((s & 0xFFFFFFFC) + 1),
        sp:read_u8((s & 0xFFFFFFFC) + 2), sp:read_u8((s & 0xFFFFFFFC) + 3)) or "--",
      reads, writes, shadowReads))
  end
  if frames == 560 then
    print(string.format("[p192] done reads=%d writes=%d shreads=%d", reads, writes, shadowReads))
    manager.machine:exit()
  end
end)
