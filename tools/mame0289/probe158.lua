-- probe158.lua: does the DSP expose register state under -debug? Enumerate a bounded prefix of the state
-- table and probe names, so 'not exposed by the Lua API' is measured rather than inferred from a plain run.
local mame = manager.machine
local dev = mame.devices[":dsp1"]
local frame = 0
local done = false
local function main()
  local dbg = mame.debugger
  if not dbg then print("[p158] no debugger"); return end
  pcall(function() dbg:command("focus :dsp1") end)
  pcall(function() dbg.execution_state = "run" end)
  print("[p158] debugger resumed")
end
main()
local function report(tag)
  local keys, n = {}, 0
  local ok = pcall(function()
    for k, _ in pairs(dev.state) do
      n = n + 1
      if n > 40 then break end
      keys[#keys+1] = tostring(k)
    end
  end)
  print(string.format("[p158] %s enumerate ok=%s walked=%d keys=%s", tag, tostring(ok), n,
    #keys > 0 and table.concat(keys, ",") or "(none)"))
  for _, name in ipairs({ "pc", "PC", "i0", "I0", "m1", "M1", "r11", "R11", "SR", "sr" }) do
    local ok2, e = pcall(function() return dev.state[name] end)
    local v = "err"
    if ok2 then v = (e == nil) and "nil" or tostring(e.value) end
    print(string.format("[p158] %s state[%s] = %s", tag, name, tostring(v)))
  end
end
emu.register_frame_done(function()
  frame = frame + 1
  if frame == 30 and not done then done = true; report("f30") end
end, "p158")
