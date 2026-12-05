-- probe201: the two post-loop lane-3 reads at 0x8000646C/0x800064A0, measured on the machine.
--
-- The CG program at 0x20096-0x200A5 sums its own program memory (896 48-bit words from 0x20000) into
-- R8 and sends bits 0-6 then 7-13 through the sender at 0x20046, so it answers those two calls with a
-- 14-bit checksum rather than the exchange loop's next bytes. The dumped program (probe199) sums to
-- 0x2FD49, i.e. bytes 0x49 then 0x7A -> 0x3D49, while the engine's block at 0x78000000 sums to
-- 0x2FCC9 -> 0x3CC9. This logs the byte the host actually reads on every lane-3 access with the PC, so
-- the machine's two answers and its own block sum can be compared against both.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe201.lua > run201.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local rd, wr = 0, 0
local blk_writes, blk_reads = 0, 0
local blk_pcs = {}
local blk_pc_order = {}

local function pc()
  return cpu.state["PC"].value & 0xFFFFFFFF
end

local function lane3_rd(offset, data, mask)
  rd = rd + 1
  if rd <= 600 then
    print(string.format("[p201] RD f%d pc=%08X data=%02X mask=%08X", frames, pc(), data & 0xFF, mask & 0xFFFFFFFF))
  end
  return data
end

local function lane3_wr(offset, data, mask)
  wr = wr + 1
  if wr <= 600 then
    print(string.format("[p201] WR f%d pc=%08X data=%02X mask=%08X", frames, pc(), data & 0xFF, mask & 0xFFFFFFFF))
  end
  return data
end

-- Which code touches the CG block: the init zeroes it at 0x8000635C and 0x80002A44 fills it.
local function blk_w(offset, data, mask)
  blk_writes = blk_writes + 1
  local p = pc()
  if not blk_pcs[p] then
    blk_pcs[p] = 0
    blk_pc_order[#blk_pc_order + 1] = p
    if #blk_pc_order <= 24 then
      print(string.format("[p201] BLKW f%d pc=%08X off=%X data=%08X", frames, p, offset, data & 0xFFFFFFFF))
    end
  end
  blk_pcs[p] = blk_pcs[p] + 1
  return data
end

local function blk_r(offset, data, mask)
  blk_reads = blk_reads + 1
  return data
end

pcall(function() sp:install_read_tap(0x780C0003, 0x780C0003, "p201l3r", lane3_rd) end)
pcall(function() sp:install_write_tap(0x780C0003, 0x780C0003, "p201l3w", lane3_wr) end)
pcall(function() sp:install_write_tap(0x78000000, 0x7800FFFF, "p201bw", blk_w) end)
pcall(function() sp:install_read_tap(0x78000000, 0x7800FFFF, "p201br", blk_r) end)

emu.register_frame_done(function()
  frames = frames + 1
  if frames == 520 or frames == 600 then
    local s = 0
    for i = 0, 0x14FF do
      s = (s + sp:read_u16(0x78000000 + i * 2)) & 0xFFFFFFFF
    end
    print(string.format(
      "[p201] f%d pc=%08X lane=%08X blk_sum14=%04X blk_sum=%08X rd=%d wr=%d blkw=%d blkr=%d",
      frames, pc(), sp:read_u32(0x780C0000), s & 0x3FFF, s, rd, wr, blk_writes, blk_reads))
    for _, p in ipairs(blk_pc_order) do
      print(string.format("[p201] blkpc %08X x%d", p, blk_pcs[p]))
    end
  end
  if frames == 620 then
    print(string.format("[p201] done rd=%d wr=%d blkw=%d blkr=%d", rd, wr, blk_writes, blk_reads))
    manager.machine:exit()
  end
end)
