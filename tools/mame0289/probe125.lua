-- probe125.lua: is the 0x3C record array at 0x803E3FF4 rewritten during a run, or filled once?
--
-- Context: static narrowing on the record's other fields (+0x0C/+0x10/+0x14 small words, the zero run
-- at +0x24/+0x2C/+0x30) gives thousands of candidates, because those small words are view-space
-- offsets that many structures store. So attribution is needed instead of inference.
--
-- The Lua watchpoint segfaults MAME (README.md item 7); a write tap is the remaining route, but a
-- control tap on the segment table at 0x8026F000 proves the tap sees CPU writes (670 of them),
-- while a tap over 0x803E0000 sees none after boot - and the pc reported inside a RAM tap is
-- 0xFF000750 for every write, so it cannot attribute the writer.
--
-- This version answers the question that decides what the writer even is: two dumps of the array,
-- sixty frames apart, plus a write count over it. If the records change between the dumps, a
-- per-frame writer exists and is invisible to program-space taps (DMA); if they do not, the array is
-- boot-time data and the per-frame work happens in the display-list builder that reads it.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe125.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return (ok and type(v) == "number") and v or 0
end

local BASE = 0x803E3FF4
local COUNT = 128 * 0x3C / 4
local frames = 0
local writes = 0

local ok, err = pcall(function()
  sp:install_write_tap(0x003E3FF4, 0x003E3FF4 + 0x3C * 128 - 1, "objrec", function(offset, data, mask)
    writes = writes + 1
  end)
end)
if not ok then print("[p125] tap failed: " .. tostring(err)) end

local function dump(f)
  for i = 0, COUNT - 1, 8 do
    local parts = {}
    for k = i, math.min(i + 7, COUNT - 1) do
      parts[#parts + 1] = string.format("%08X", u32(BASE + 4 * k))
    end
    print(string.format("[p125] f%d %02X %s", f, 4 * i, table.concat(parts, " ")))
  end
  print(string.format("[p125] f%d writes-so-far=%d", f, writes))
end

local function tick()
  frames = frames + 1
  if frames == 1500 or frames == 1560 then dump(frames) end
end
emu.register_frame_done(tick, "p125")
