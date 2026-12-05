-- probe156.lua: (a) read the DSP's own index/stride registers at every frame across the switch - i0 says
-- where the load routine reads, m1 says the stride; (b) at frame 516, sweep shared RAM for the hSync packet:
-- the address 0x02400188, the halves 0x0240/0x0188, and the data word 0x025B0027.
local mame = manager.machine
local dev = mame.devices[":dsp1"]
local data = dev.spaces["data"]
local frame = 0
local function reg(name)
  local e = dev.state[name]
  if e == nil then return nil end
  return e.value
end
local function hx(v) return v and string.format("%X", v) or "nil" end
emu.register_frame_done(function()
  frame = frame + 1
  if frame >= 505 and frame <= 517 then
    local i0, m1 = reg("i0"), reg("m1")
    print(string.format("[p156] f%d pc=%s i0=%s m0=%s m1=%s i1=%s r11=%s r0=%s r1=%s",
      frame, hx(reg("pc")), hx(i0), hx(reg("m0")), hx(m1), hx(reg("i1")), hx(reg("r11")),
      hx(reg("r0")), hx(reg("r1"))))
    if i0 and frame == 516 then
      local ctx = {}
      for j = 0, 7 do ctx[#ctx+1] = string.format("%08X", data:read_u32(i0 + j*4)) end
      print("[p156] f516 [i0..i0+7] = " .. table.concat(ctx, " "))
    end
  end
  if frame == 516 then
    local hits = {}
    for a = 0x400000, 0x43FFFC, 4 do
      local v = data:read_u32(a)
      if v == 0x02400188 or v == 0x025B0027 or v == 0x00000240 or v == 0x00000188 then
        if #hits < 12 then hits[#hits+1] = string.format("%X:%08X", a, v) end
      end
    end
    print("[p156] f516 shared-RAM hits for packet words: " .. (#hits == 0 and "none" or table.concat(hits, " ")))
  end
end, "p156")
