-- probe218: the timebase ticks between two of the main loop's external interrupts.
--
-- probe217 showed the CG counter at 0x80250034 incrementing once per frame with EXIER = 0x10 and
-- EVPR = 0x80000000, so the machine takes the 0x80000500 external vector once per frame and the engine needs
-- that period in its own timebase. This prints TBL/TBH with the per-frame delta and the counter beside it.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe218.lua > run218.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local prevTbl = nil
local prevCount = nil

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end
local function state(name)
  local ok, item = pcall(function() return cpu.state[name] end)
  if ok and item ~= nil then return item.value & 0xFFFFFFFF end
  return nil
end
local function mem(a) return sp:read_u32(a & 0x7FFFFFFF) & 0xFFFFFFFF end

emu.register_frame_done(function()
  frames = frames + 1
  if frames < 600 or frames > 640 then
    if frames == 641 then manager.machine:exit() end
    return
  end

  local tbl = state("TBL")
  local tbh = state("TBH")
  local count = mem(0x80250034)
  local dT = (prevTbl ~= nil) and ((tbl - prevTbl) & 0xFFFFFFFF) or 0
  local dC = (prevCount ~= nil) and (count - prevCount) or 0
  print(string.format("[p218] f%d TB=%08X%08X delta=%d cg=%08X delta=%d", frames,
    tbh and tbh or 0, tbl and tbl or 0, dT, count, dC))
  prevTbl = tbl
  prevCount = count
end)
