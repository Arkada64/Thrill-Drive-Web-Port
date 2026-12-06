-- probe220: the machine's cost of one external interrupt, so the engine's handler can be compared to it.
--
-- The engine now takes the CG interrupt once per frame and its counter at 0x80250034 tracks MAME, but it
-- spends roughly 500,000 steps inside the handler each frame and returns to the main loop only ~2,000 times
-- between interrupts. This counts the instructions MAME executes between the vector at 0x80000500 and the
-- `rfi` at 0x8000058C, with a histogram of the handler's own PCs.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe220.lua > run220.log 2>&1

local cpu = manager.machine.devices[":maincpu"]

local frames = 0
local inIsr = false
local total = 0
local isrTotal = 0
local isrFrames = 0
local hist = {}
local armFrom, armTo = 620, 626

local ok = pcall(function()
  cpu.debug:set_instruction_hook(function(pc)
    pc = pc & 0x7FFFFFFF
    total = total + 1
    if pc == 0x500 then inIsr = true; isrFrames = isrFrames + 1 end
    if inIsr then
      isrTotal = isrTotal + 1
      if pc >= 0x500 and pc < 0x8000 then hist[pc] = (hist[pc] or 0) + 1 end
      if pc == 0x58C then inIsr = false end
    end
  end)
end)
print("[p220] instruction hook " .. (ok and "installed" or "UNAVAILABLE"))

emu.register_frame_done(function()
  frames = frames + 1
  if frames < armFrom then return end
  if frames == armTo then
    print(string.format("[p220] %d frames: %d instructions, %d inside the handler (%d per frame)",
      armTo - armFrom, total, isrTotal, isrFrames > 0 and (isrTotal // isrFrames) or 0))
    local list = {}
    for pc, n in pairs(hist) do list[#list + 1] = { pc = pc, n = n } end
    table.sort(list, function(a, b) return a.n > b.n end)
    for i = 1, math.min(12, #list) do
      print(string.format("[p220]   handler pc %08X x%d", list[i].pc, list[i].n))
    end
    manager.machine:exit()
  end
end)
