-- probe41.lua: do the CG taps work at all, and does the comm register move with the window?
--
-- probe40 shows the host-visible shared window is not growing: it alternates between two stable
-- contents, ~6500 and ~15000 non-zero words, every 25-50 frames, while the DSP's PC keeps moving
-- (0x20815, 0x22335, 0x22447 ...). Two readings fit an alternation:
--
--   (a) the bank bit really is toggling - konppc's `m_dsp_shared_ram_bank` is set only by a host
--       comm write, bit 24 (cgboard_dsp_comm_w_ppc) - so the host is writing comm and our comm
--       tap is under-counting;
--   (b) the taps are blind here, in which case both "0 host writes" and "0 DSP writes" are
--       worthless and the writer has to be found another way.
--
-- This probe separates them. First it writes to the CG window from Lua, which goes through the
-- same address space the CPU uses, and prints the tap counters immediately before and after: a
-- tap that cannot see its own test write cannot be trusted for any other conclusion. Then it
-- prints the comm register word and the host non-zero count together, so the bank bit can be
-- correlated with the window instead of inferred.
--
-- The marker write at frame 400 does corrupt two words of CG RAM. That is why this is a
-- throwaway diagnostic run and not part of the measurement series.
--
-- Runs under: mame -autoboot_script probe41.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 30

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local shRead, shWrite, cmRead, cmWrite = 0, 0, 0, 0
local tested = false

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a) end)
  if ok then return v end
  return nil
end

pcall(function()
  sp:install_read_tap(0x78000000, 0x7800FFFF, "p41shr", function(off, data, mask)
    shRead = shRead + 1
    return data
  end)
  sp:install_write_tap(0x78000000, 0x7800FFFF, "p41shw", function(off, data, mask)
    shWrite = shWrite + 1
    return data
  end)
  sp:install_read_tap(0x780C0000, 0x780C0003, "p41cmr", function(off, data, mask)
    cmRead = cmRead + 1
    return data
  end)
  sp:install_write_tap(0x780C0000, 0x780C0003, "p41cmw", function(off, data, mask)
    cmWrite = cmWrite + 1
    print(string.format("[p41] comm WRITE at f=%d data=%08X mask=%08X", frames, data, mask))
    return data
  end)
end)

local function hostCount()
  local n = 0
  for o = 0, 0x3FFF do
    local ok, v = pcall(function() return sp:read_u32(0x78000000 + o * 4) end)
    if ok and v ~= 0 then n = n + 1 end
  end
  return n
end

local function tapTest()
  tested = true
  local before = { shRead, shWrite, cmRead, cmWrite, hostCount(), u32(0x78000000), u32(0x780C0000) }
  local okw = pcall(function() sp:write_u32(0x78000000, 0xCAFEBABE) end)
  local okc = pcall(function() sp:write_u32(0x780C0000, 0x01000000) end)
  local after = { shRead, shWrite, cmRead, cmWrite, hostCount(), u32(0x78000000), u32(0x780C0000) }
  print(string.format("[p41] tap test f=%d writeok=%s/%s", frames, tostring(okw), tostring(okc)))
  print(string.format("[p41]   shared read %d->%d  write %d->%d  host[0] %08X->%08X  nonzero %d->%d",
    before[1], after[1], before[2], after[2], before[6] or 0, after[6] or 0, before[5], after[5]))
  print(string.format("[p41]   comm read %d->%d  write %d->%d  comm %08X->%08X",
    before[3], after[3], before[4], after[4], before[7] or 0, after[7] or 0))
end

local function tick()
  frames = frames + 1
  if frames == 400 and not tested then tapTest() end
  if frames % 25 == 0 and frames > 400 then
    local comm = u32(0x780C0000) or 0
    print(string.format("[p41] f=%d nonzero=%d comm=%08X bank24=%d shW=%d cmW=%d",
      frames, hostCount(), comm, comm % 33554432 >= 16777216 and 1 or 0, shWrite, cmWrite))
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p41") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p41") end) end
print("[p41] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    print(string.format("[p41] stop f=%d shared r/w=%d/%d comm r/w=%d/%d",
      frames, shRead, shWrite, cmRead, cmWrite))
  end)
end)
