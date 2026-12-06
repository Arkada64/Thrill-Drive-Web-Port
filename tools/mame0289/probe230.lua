-- probe230.lua: the mailbox dispatch's byte -> target pair, measured.
--
-- `0x2001C` reads the host's byte from `DM(0x03400000)`, masks it to seven bits into `I15` and
-- does `PX = PM(0x00020026, I15)` / `I15 = PX2` / `JUMP (M8, I15)` at `0x20025`. Register taps on
-- :dsp1 do not fire (probe58/145/200) and bpset is inert (probe161), but the debugger's `trace`
-- writes a readable instruction stream (probe228), and the two delay slots after the jump mean the
-- target is the third PC after `0x20025`. This probe traces a window around the main loop's first
-- send and samples the host's byte once per frame, so the trace's dispatch target can be paired
-- with the byte that caused it.
local mame = manager.machine
local cpu = mame.devices[":dsp1"]
local dspace = cpu.spaces["data"]
local frame = 0
local traceFrom, traceTo = 596, 612

local function reg(n)
  local ok, v = pcall(function() return cpu.state[n].value end)
  if ok and v ~= nil then return v end
  return nil
end

local function u32(v)
  if v == nil then return "?" end
  return string.format("%08X", v & 0xFFFFFFFF)
end

print("[p230] trace window " .. traceFrom .. "-" .. traceTo)

do
  local dbg = mame.debugger
  if dbg then
    pcall(function() dbg:command("focus :dsp1") end)
    pcall(function() dbg.execution_state = "run" end)
    print("[p230] execution_state=" .. tostring(dbg.execution_state))
  else
    print("[p230] no debugger")
  end
end

emu.register_frame_done(function()
  frame = frame + 1
  local byte = dspace:read_u16(0x3400000)
  if frame >= 585 and frame <= 618 then
    print(string.format("[p230] f%d PC=%s I4=%s I15=%s R0=%s mailbox=%s",
      frame, u32(reg("PC")), u32(reg("I4")), u32(reg("I15")), u32(reg("R0")), u32(byte)))
  end
  if frame == traceFrom then
    local dbg = mame.debugger
    if dbg then
      local ok, err = pcall(function() dbg:command("trace dumps/p230-dsp.tr,:dsp1") end)
      print("[p230] trace on: " .. (ok and "ok" or tostring(err)))
    end
  elseif frame == traceTo then
    local dbg = mame.debugger
    if dbg then
      local ok, err = pcall(function() dbg:command("trace off,:dsp1") end)
      print("[p230] trace off: " .. (ok and "ok" or tostring(err)))
    end
  elseif frame == traceTo + 3 then
    local f = io.open("dumps/p230-dsp.tr", "rb")
    local size = -1
    if f then size = f:seek("end"); f:close() end
    print("[p230] trace bytes " .. size)
    emu.exit(0)
  end
end, "p230")
