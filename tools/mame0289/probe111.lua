-- probe111.lua: does the imgui debugger execute breakpoint actions?
--
-- probe106 proved cpu.debug:bpset installs and the CPU halts, but under `-debugger none` the action
-- (printf/save/g) produced neither output nor files. The one lever left untested is `-debugger imgui`,
-- which runs a real debugger UI and therefore a real debugger console.
--
-- The action is deliberately redundant so a running action cannot hide:
--   logerror  -> the error log (with -log)
--   save      -> dumps/loop-table.bin, dumps/loop-frame.bin (a file appearing is proof of execution)
--   printf    -> the debug console
-- and the guard counter below prints every 300 frames, which also shows whether the machine kept
-- running after the break (the action's trailing `g` is what resumes it).
--
-- Runs under: ./mame.exe thrilldgkk -video none -sound none -nowindow -debug -debugger imgui \
--               -log -seconds_to_run 20 -autoboot_script probe111.lua
-- or, if imgui refuses a windowless video target, the same with -video soft -window.

local mame = manager.machine
local cpu = mame.devices[":maincpu"]

local dbg = cpu.debug
print("[p111] debug object: " .. tostring(dbg ~= nil))

local action = '{ logerror "CAP111 pc=%08x r1=%08x r15=%08x r30=%08x\\n",pc,r1,r15,r30 ; ' ..
               'save dumps/loop-table.bin,r30,0x1a4 ; save dumps/loop-frame.bin,r1,0x100 ; g }'
local ok, res = pcall(function() return dbg:bpset(0x8004b4ec, "", action) end)
print(string.format("[p111] bpset -> ok=%s res=%s", tostring(ok), tostring(res)))

local listed = pcall(function() return dbg:bplist() end)
print("[p111] bplist ran: " .. tostring(listed))

local frames = 0
local function tick()
  frames = frames + 1
  if frames % 300 == 0 then print(string.format("[p111] f=%d (machine still running)", frames)) end
end
emu.register_frame_done(tick, "p111")
