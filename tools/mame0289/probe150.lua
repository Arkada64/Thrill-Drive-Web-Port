-- probe150.lua: trace the DSP across the switch AND sample the two readable video registers, so we know
-- the trace covers a run in which the mode set actually happened.
local mame = manager.machine
local data = mame.devices[":dsp1"].spaces["data"]
local frame = 0
local function size(p)
  local f = io.open(p, "rb"); if not f then return -1 end
  local s = f:seek("end"); f:close(); return s
end
local function main()
  local dbg = mame.debugger
  if not dbg then print("[p150] no debugger"); return end
  pcall(function() dbg:command("focus :dsp1") end)
  pcall(function() dbg.execution_state = "run" end)
end
local function regs(label)
  print(string.format("[p150] %s: backPorch(0x82)=0x%08X videoDimensions(0x83)=0x%08X",
    label, data:read_u32(0x2400082), data:read_u32(0x2400083)))
end
main()
emu.register_frame_done(function()
  frame = frame + 1
  local dbg = mame.debugger
  if frame == 505 then
    pcall(function() dbg:command("trace dumps/p150-dsp.tr,:dsp1") end)
    regs("frame 505 (trace on)")
  elseif frame == 513 then
    regs("frame 513")
  elseif frame == 516 then
    regs("frame 516")
  elseif frame == 517 then
    pcall(function() dbg:command("trace off,:dsp1") end)
    print("[p150] trace size " .. size("dumps/p150-dsp.tr"))
  end
end, "p150")
