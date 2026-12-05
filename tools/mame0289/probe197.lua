-- probe197: who is running when comm byte 3 changes?
--
-- konppc's PowerPC read is `m_dsp_comm_sharc[0] | (m_dsp_state << 16)`, so byte 3 of a 32-bit read
-- of 0x780C0000 is the SHARC's own comm byte and byte 1 is m_dsp_state. probe191/193 measured byte 3
-- as 0x82 (f488), 0xEC (f489), 0x80 (f490) and 0x00/0x80 afterwards. If the DSP is still held in
-- reset at those frames then no program can be writing that byte, and the change has to come from the
-- device side instead. This samples the DSP's PC, MODE1 and IMASK beside bytes 1 and 3 every frame
-- from 470 to 560, and at a sub-frame cadence across 486-494 so a transition is caught where it
-- happens rather than at a frame boundary.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe197.lua > run197.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]
local dsp = manager.machine.devices[":dsp1"]
local dspc = dsp.spaces["program"]

local frames = 0
local function dspPc()
  local ok, v = pcall(function() return dsp.state["pc"].value & 0xFFFFFFFF end)
  if ok and v then return v end
  return 0xFFFFFFFF
end
local function dspReg(name)
  local ok, v = pcall(function() return dsp.state[name].value & 0xFFFFFFFF end)
  if ok and v then return v end
  return 0
end

-- Sub-frame sampling: the scheduler calls this once per timeslice, far finer than a frame.
local lastByte3 = nil
emu.register_periodic(function()
  if frames < 484 or frames > 496 then return end
  local b3 = sp:read_u8(0x780C0003)
  if b3 == lastByte3 then return end
  lastByte3 = b3
  print(string.format("[p197] sub f%d byte3=%02X byte1=%02X dspPC=%08X mode1=%04X imask=%04X",
    frames, b3, sp:read_u8(0x780C0001), dspPc(), dspReg("mode1"), dspReg("imask")))
end)

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 470 and frames <= 560 and (frames % 2 == 0 or (frames >= 486 and frames <= 496)) then
    print(string.format("[p197] f%d pc=%08X comm=%08X byte1=%02X byte3=%02X dspPC=%08X mode1=%04X imask=%04X",
      frames, cpu.state["PC"].value & 0xFFFFFFFF, sp:read_u32(0x780C0000),
      sp:read_u8(0x780C0001), sp:read_u8(0x780C0003), dspPc(), dspReg("mode1"), dspReg("imask")))
  end
  if frames == 560 then
    print(string.format("[p197] done dspPC=%08X", dspPc()))
    manager.machine:exit()
  end
end)
