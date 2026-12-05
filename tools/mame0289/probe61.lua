-- probe61.lua: is I0 a live pointer into the Voodoo BAR, or a leftover constant?
--
-- probe54 sampled :dsp1's address registers once per periodic tick and found I0 = 0x2480058 at both
-- f600 and f2400, inside the 0x2400000-0x27FFFFF window that hornet_state::sharc_map routes to
-- k033906 (and from there to the Voodoo's 16 MB core_map). Taps on the SHARC are blind - probe58 put
-- the same taps on data RAM and shared RAM and counted zero on ranges the DSP certainly uses - and
-- the voodoo device exposes no state and no space, so register values are the only instrument.
--
-- If the firmware is feeding the FIFO, I0 (or a sibling) must move within the window as it walks a
-- command or vertex block. If I0 never changes while the program is running, it is a constant set at
-- init and pointing there proves only that the firmware knows the address.
--
-- Prints, once per frame bucket: distinct I0 values, min/max, count inside the window, and the same
-- for I1 (shared RAM), I4, I6, I7.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe61.lua

local mame = manager.machine
local dsp = mame.devices[":dsp1"]
local frames = 0
local names = { "I0", "I1", "I2", "I3", "I4", "I5", "I6", "I7" }
local seen = {}
local win = { lo = 0x2400000, hi = 0x27FFFFF }
local shared = { lo = 0x0400000, hi = 0x041FFFF }
local inWin, inShared, total = {}, {}, 0

for _, n in ipairs(names) do
  seen[n] = { values = {}, min = nil, max = nil, count = 0 }
  inWin[n] = 0
  inShared[n] = 0
end

local function reg(n)
  local ok, e = pcall(function() return dsp.state[n].value end)
  if ok and type(e) == "number" then return e end
  return nil
end

pcall(function()
  emu.register_periodic(function()
    for _, n in ipairs(names) do
      local v = reg(n)
      if v then
        local s = seen[n]
        s.values[v] = (s.values[v] or 0) + 1
        s.count = s.count + 1
        if s.min == nil or v < s.min then s.min = v end
        if s.max == nil or v > s.max then s.max = v end
        if v >= win.lo and v <= win.hi then inWin[n] = inWin[n] + 1 end
        if v >= shared.lo and v <= shared.hi then inShared[n] = inShared[n] + 1 end
      end
    end
    total = total + 1
  end)
end)

local function tick()
  frames = frames + 1
  if frames % 900 == 0 then
    for _, n in ipairs(names) do
      local s = seen[n]
      local distinct = 0
      for _ in pairs(s.values) do distinct = distinct + 1 end
      if distinct > 0 then
        print(string.format("[p61] f=%d %s distinct=%d min=%07X max=%07X inPCI=%d inShared=%d samples=%d",
          frames, n, distinct, s.min or 0, s.max or 0, inWin[n], inShared[n], total))
      end
    end
  end
  if frames == 2400 then
    for _, n in ipairs({ "I0", "I1" }) do
      local vk = {}
      for k in pairs(seen[n].values) do vk[#vk + 1] = k end
      table.sort(vk, function(a, b) return seen[n].values[a] > seen[n].values[b] end)
      local parts = {}
      for i = 1, math.min(#vk, 10) do
        parts[#parts + 1] = string.format("%07X x%d", vk[i], seen[n].values[vk[i]])
      end
      print("[p61] top " .. n .. ": " .. table.concat(parts, " "))
    end
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p61") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p61") end) end
print("[p61] hook ok=" .. tostring(hooked))
