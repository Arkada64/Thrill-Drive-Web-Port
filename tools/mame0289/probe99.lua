-- probe99.lua: how long a frame actually takes on the machine.
--
-- The port's vblank period has to come from the hardware, not from a number typed into the runner.
-- MAME keeps emulated time exactly, so the duration between two frame_done callbacks is the screen
-- period as the driver produces it: `voodoo_1_device` is set up with
-- `set_raw(XTAL(16'000'000), 644, 41, 553, 428, 27, 411)` in hornet.cpp, i.e. 644 x 428 = 275,632
-- clocks a frame at 16 MHz. This samples `manager.machine.time` on a run of frames so that claim is
-- measured rather than transcribed, and logs the timebase too in case the CPU tick rate is wanted.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 14
--                                        -autoboot_script probe99.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local frames = 0
local LO, HI = 560, 700

local function now()
  local t = mame.time
  local ok, secs = pcall(function() return t.seconds end)
  if not ok or type(secs) ~= "number" then secs = -1 end
  local ok2, atto = pcall(function() return t.attoseconds end)
  if not ok2 or type(atto) ~= "number" then atto = 0 end
  return secs, atto
end

local function tick()
  frames = frames + 1
  if frames < LO or frames > HI then return end
  local secs, atto = now()
  local ctr = u32(u32(0x80247AA4 + 4) + 0x30)
  -- One line per frame is a lot; the endpoints and every tenth frame are enough to regress.
  if frames == LO or frames == HI or frames % 10 == 0 then
    print(string.format("[p99] f=%d secs=%d atto=%s ctr=%08X", frames, secs, tostring(atto), ctr))
  end
end
emu.register_frame_done(tick, "p99")
