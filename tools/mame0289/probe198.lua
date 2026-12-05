-- probe198: is the SHARC executing when it writes comm byte 3, and what is the code?
-- konppc writes m_dsp_comm_sharc[] only from dsp_comm_sharc_w, i.e. from the SHARC program, and the
-- PowerPC reads that byte at 0x780C0003. probe197 used the wrong register names ("pc"), so the DSP
-- state is unmeasured; this uses probe29's names ("PC", "MODE1", "IMASK"), prints the instruction at
-- the DSP's PC, and dumps program RAM at the two frames where byte 3 moves (488, 496).
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local dsp = mame.devices[":dsp1"]
local prog = dsp.spaces["program"]

local frames = 0
local function reg(dev, name)
  local ok, v = pcall(function() return dev.state[name].value & 0xFFFFFFFF end)
  if ok and v then return v end
  return nil
end

local function dump(tag)
  local f = io.open("dumps/p198-prog-" .. tag .. ".bin", "wb")
  if not f then print("[p198] cannot write dump") return end
  local ok, chunk = pcall(function() return prog:read_range(0x20000, 0x207FF, 8) end)
  if ok then f:write(chunk) end
  f:close()
  print(string.format("[p198] dumped dumps/p198-prog-%s.bin", tag))
end

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 480 and frames <= 500 then
    local pc = reg(dsp, "PC")
    local word = nil
    if pc and pc >= 0x20000 and pc < 0x30000 then
      local ok, w = pcall(function() return prog:read_u64(pc) end)
      if ok then word = w end
    end
    print(string.format("[p198] f%d byte3=%02X dspPC=%s mode1=%s imask=%s word=%s ppc=%08X",
      frames, sp:read_u8(0x780C0003),
      pc and string.format("%08X", pc) or "--",
      reg(dsp, "MODE1") and string.format("%04X", reg(dsp, "MODE1")) or "--",
      reg(dsp, "IMASK") and string.format("%04X", reg(dsp, "IMASK")) or "--",
      word and string.format("%012X", word) or "--",
      cpu.state["PC"].value & 0xFFFFFFFF))
  end
  if frames == 488 then dump("488") end
  if frames == 496 then dump("496") end
  if frames == 500 then manager.machine:exit() end
end)
