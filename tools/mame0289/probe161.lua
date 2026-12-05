-- probe161.lua: where the debugger can and cannot stop the DSP. One probe, three exclusive phases, selected
-- by a sentinel file in the run directory:
--   phase 1 (p161.phase1): focus the DSP, install both bpsets, sample the action's marker, then attempt the
--           halt. Shows: breakpoints never stop execution and their actions never run; the halt reports
--           "stop" yet the frame counter keeps going, i.e. focus makes execution_state a no-op.
--   phase 2 (p161.phase2): focus the DSP, no breakpoints, halt once and try to step inside that halt.
--           Shows: state reads "run", machine keeps running, step never advances PC.
--   phase 3 (p161.phase3): no focus, no breakpoints - a pristine console. Halt once and never resume.
--           Shows: the halt IS honoured (frames stop, the run has to be killed).
local mame = manager.machine
local dev = mame.devices[":dsp1"]
local data = dev.spaces["data"]
local frame = 0

local function sentinel(name)
  local h = io.open(name, "rb")
  if h then io.close(h); return true end
  return false
end
local phase3 = sentinel("p161.phase3")
local phase2 = (not phase3) and sentinel("p161.phase2")
local phase1 = (not phase3) and (not phase2)

local function r(n) local e = dev.state[n]; return e and e.value or nil end
local function hx(v) return v and string.format("%X", v) or "nil" end
local function mark(a) local v = data:read_u32(a); return v ~= 0 and string.format("%X", v) or "nil" end

local function main()
  local dbg = mame.debugger
  if not dbg then print("[p161] no debugger"); return end
  if not phase3 then pcall(function() dbg:command("focus :dsp1") end) end
  pcall(function() dbg.execution_state = "run" end)
  print("[p161] resumed, phase " .. (phase3 and "3 (pristine, no focus)" or (phase2 and "2" or "1 (focused)")))
end
main()

emu.register_frame_done(function()
  frame = frame + 1
  local dbg = mame.debugger
  if not dbg then return end

  if phase1 then
    if frame == 503 then
      local a = pcall(function() dbg:command("bpset 0x020293,,{ halt }") end)
      local b = pcall(function()
        dbg:command('bpset 0x80A4C,,{ set 1:0x500000=0xBEEF ; set 1:0x500004=I1 ; set 1:0x500008=R11 ; set 1:0x50000C=PC ; g }')
      end)
      print(string.format("[p161] phase1 bpset installs: word=%s byte+marker=%s", tostring(a), tostring(b)))
    elseif frame == 504 or frame == 505 then
      print(string.format("[p161] phase1 f%d marker=%s I1=%s R11=%s PC=%s", frame,
        mark(0x500000), mark(0x500004), mark(0x500008), mark(0x50000C)))
    elseif frame == 506 then
      pcall(function() dbg.execution_state = "stop" end)
      print("[p161] phase1 halt attempt with focus+breakpoints: state=" .. tostring(dbg.execution_state))
    end
    if frame >= 507 and frame <= 517 then
      print("[p161] phase1 frame " .. frame .. " (breakpoint live, counter still passing)")
    end
    if frame == 517 then
      print("[p161] phase1 done: 0x020293 executes 23 times in frames 505-517 per the trace; no halt, no marker")
    end

  elseif phase2 then
    if frame == 506 then
      local ok = pcall(function() dbg.execution_state = "stop" end)
      local pc0 = r("PC")
      pcall(function() dbg:command("step :dsp1") end)
      local pc1 = r("PC")
      pcall(function() dbg:command("step") end)
      local pc2 = r("PC")
      print(string.format("[p161] phase2 halt at f506: ok=%s state=%s pc0=%s step:dsp1=%s bare step=%s advanced=%s",
        tostring(ok), tostring(dbg.execution_state), hx(pc0), hx(pc1), hx(pc2), tostring(pc1 ~= pc0 or pc2 ~= pc0)))
      print("[p161] phase2: no resume - if a later frame prints, the halt was not honoured")
    end
    if frame >= 507 and frame <= 512 then print("[p161] phase2 frame " .. frame .. " (still running)") end

  else -- phase 3
    if frame == 506 then
      local ok = pcall(function() dbg.execution_state = "stop" end)
      print(string.format("[p161] phase3 halt at f506 with no focus and no bpset: ok=%s state=%s - no resume",
        tostring(ok), tostring(dbg.execution_state)))
      print("[p161] phase3: if any frame after 506 prints, the halt was not honoured")
    end
    if frame >= 507 and frame <= 512 then print("[p161] phase3 frame " .. frame .. " (still running)") end
  end
end, "p161")
