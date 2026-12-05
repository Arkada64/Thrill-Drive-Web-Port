-- probe203: does the machine's 14-bit compare at 0x800064B8 pass or fail?
--
-- Neither side of the init could be observed with memory taps on this driver (probe193/195/201 all
-- count zero), and frame-boundary sampling is far too coarse for an eight-instruction window. This
-- samples the PC continuously through emu.register_periodic instead, and whenever it lands in the
-- compare's basic block it prints the compared registers. The two outcomes are only distinguishable
-- here: `beq` at 0x800064BC goes on to 0x800064D8 (return 0) and the fall-through goes to 0x800064C0
-- (return assembled | 0x18000000). Which one the machine takes is what the engine needs.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe203.lua > run203.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]
local frames = 0
local ticks = 0
local hits = 0

local function pc()
  return cpu.state["PC"].value & 0xFFFFFFFF
end

local function regs()
  local function r(n)
    local ok, it = pcall(function() return cpu.state[n].value end)
    if ok and it ~= nil then return it & 0xFFFFFFFF end
    return 0xDEADBEEF
  end
  return r
end

emu.register_periodic(function()
  ticks = ticks + 1
  local p = pc()
  -- 0x800064AC-0x800064C0 is the packing and compare; nothing else in the boot sits there.
  if p >= 0x800064AC and p <= 0x800064C0 then
    hits = hits + 1
    if hits <= 40 then
      local r = regs()
      print(string.format("[p203] f%d pc=%08X r3=%08X r4=%08X r23=%08X r30=%08X lane=%08X",
        frames, p, r("r3"), r("r4"), r("r23"), r("r30"), sp:read_u32(0x780C0000)))
    end
  end
end)

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 530 and frames <= 540 then
    print(string.format("[p203] f%d ticks=%d hits=%d pc=%08X", frames, ticks, hits, pc()))
  end
  if frames == 600 then
    print(string.format("[p203] done ticks=%d hits=%d", ticks, hits))
    manager.machine:exit()
  end
end)
