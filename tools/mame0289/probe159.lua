-- probe159.lua: the state names are uppercase (probe158), so the packet base and stride are readable without
-- the debugger. Log PC, I0, I1, M0/M1 and R11 at every frame across the switch, plus the words at I0.
local mame = manager.machine
local dev = mame.devices[":dsp1"]
local data = dev.spaces["data"]
local frame = 0
local function r(n)
  local e = dev.state[n]
  return e and e.value or nil
end
local function hx(v) return v and string.format("%X", v) or "nil" end
emu.register_frame_done(function()
  frame = frame + 1
  if frame >= 505 and frame <= 517 then
    local i0, m1 = r("I0"), r("M1")
    local ctx = ""
    if i0 and i0 > 0x1000 then
      local w = {}
      for j = 0, 5 do w[#w+1] = string.format("%08X", data:read_u32(i0 + j*4)) end
      ctx = " | [I0..+5]=" .. table.concat(w, " ")
      if m1 and m1 ~= 1 and m1 > 0 then
        ctx = ctx .. string.format(" | stride M1=%d -> [I0+%d]=%08X", m1, m1*4, data:read_u32(i0 + m1*4))
      end
    end
    print(string.format("[p159] f%d PC=%s I0=%s M0=%s M1=%s I1=%s R11=%s R0=%s R1=%s%s",
      frame, hx(r("PC")), hx(i0), hx(r("M0")), hx(m1), hx(r("I1")), hx(r("R11")), hx(r("R0")), hx(r("R1")), ctx))
  end
end, "p159")
