-- probe204: does the CG program run its program-memory checksum, and what sum does it hold?
--
-- 0x20096-0x200A5 sums 0x380 program words from 0x20000 into R8 and sends bits 0-6 then 7-13 through
-- the sender at 0x20046. The dumped program (probe199) sums to 0x2FD49. Sampling R8 with the DSP's PC
-- shows whether that code runs after the 0x80-exchange loop (host frames 488-532, probe202) and what
-- value it reaches, which is what the host's two extra calls at 0x8000646C/0x800064A0 receive.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe204.lua > run204.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local dsp = manager.machine.devices[":dsp1"]
local frames = 0

local function dreg(name)
  local ok, item = pcall(function() return dsp.state[name] end)
  if ok and item ~= nil then
    local ok2, v = pcall(function() return item.value end)
    if ok2 then return v & 0xFFFFFFFF end
  end
  return nil
end

local function fmt(v)
  if v == nil then return "?" end
  return string.format("%08X", v)
end

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 525 and frames <= 545 then
    print(string.format("[p204] f%d hostpc=%08X dsppc=%s R8=%s R12=%s R14=%s R15=%s USTAT1=%s I15=%s",
      frames, cpu.state["PC"].value & 0xFFFFFFFF,
      fmt(dreg("PC")), fmt(dreg("R8")), fmt(dreg("R12")), fmt(dreg("R14")), fmt(dreg("R15")),
      fmt(dreg("USTAT1")), fmt(dreg("I15"))))
  end
  if frames == 600 then manager.machine:exit() end
end)
