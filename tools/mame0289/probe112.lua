-- probe112.lua: the imgui iteration of probe111, with the machine explicitly resumed.
--
-- probe111 under `-debug -debugger imgui -video bgfx` installed the breakpoint (bp 1) but the frame
-- ticker never reached frame 300: the emulation was still stopped at the debugger, so neither the
-- action nor `-seconds_to_run` could ever happen. This probe resumes with cpu.debug:go() and installs
-- a control breakpoint at 0x80002D50, which runs 144 times during boot (probe107), so "do actions
-- execute at all" is answered in the first second instead of at frame 600.
--
-- Proof of execution is a file, not a console line: dumps/boot-test.bin from the boot breakpoint and
-- dumps/loop-table.bin + dumps/loop-frame.bin from the span loop.
--
-- Runs under: ./mame.exe thrilldgkk -video bgfx -sound none -window -debug -debugger imgui -log \
--               -seconds_to_run 20 -autoboot_script probe112.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local dbg = cpu.debug

local bootAction = '{ logerror "CAP112-BOOT pc=%08x r1=%08x\\n",pc,r1 ; save dumps/boot-test.bin,pc,0x40 ; g }'
local loopAction = '{ logerror "CAP112-LOOP pc=%08x r1=%08x r15=%08x r30=%08x\\n",pc,r1,r15,r30 ; ' ..
                   'save dumps/loop-table.bin,r30,0x1a4 ; save dumps/loop-frame.bin,r1,0x100 ; g }'

local ok1, res1 = pcall(function() return dbg:bpset(0x80002d50, "", bootAction) end)
local ok2, res2 = pcall(function() return dbg:bpset(0x8004b4ec, "", loopAction) end)
print(string.format("[p112] boot bp -> ok=%s res=%s", tostring(ok1), tostring(res1)))
print(string.format("[p112] loop bp -> ok=%s res=%s", tostring(ok2), tostring(res2)))

local okg, resg = pcall(function() return dbg:go() end)
print(string.format("[p112] go -> ok=%s res=%s", tostring(okg), tostring(resg)))

local frames = 0
local function tick()
  frames = frames + 1
  if frames % 100 == 0 then print(string.format("[p112] f=%d", frames)) end
end
emu.register_frame_done(tick, "p112")
