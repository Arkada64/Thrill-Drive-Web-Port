-- probe58.lua: control experiment for the DSP taps, plus the bridge register window.
--
-- probe57 installed write taps on the SHARC's PCI aperture (0x2400000-0x27FFFFF) and counted zero
-- writes over 3300 frames, while probe54 had seen I0 sitting at 0x2480058 for 1798 samples. One of
-- those readings is wrong, so this probe puts the same taps on ranges the DSP is known to touch:
--
--   * 0x0400000-0x041FFFF  CG shared RAM, where the display list lives (I1 = 0x400022)
--   * 0x0500000-0x05FFFFF  the DSP's own data RAM
--   * 0x3500000-0x35000FF  konppc's `cgboard_k033906_r/w` window, the PCI bridge's own registers
--   * 0x2400000-0x27FFFFF  the PCI memory aperture, revisited
--
-- If the shared-RAM and data-RAM taps fire and the two others do not, the taps work and the zero
-- on the aperture is a fact about the machine: the firmware is not driving the Voodoo by writing
-- into its BAR. If nothing at all fires, the taps are blind on this space and the reading is void.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe58.lua

local mame = manager.machine
local dsp = mame.devices[":dsp1"]

local ranges = {
  { name = "shared", lo = 0x0400000, hi = 0x041FFFF },
  { name = "dataram", lo = 0x0500000, hi = 0x05FFFFF },
  { name = "pci-bar", lo = 0x2400000, hi = 0x27FFFFF },
  { name = "k033906", lo = 0x3500000, hi = 0x35000FF },
  { name = "comm", lo = 0x3400000, hi = 0x34000FF },
}

local stats = {}
for _, r in ipairs(ranges) do
  stats[r.name] = { reads = 0, writes = 0, offsets = {}, values = {}, sample = {} }
end

local frames = 0
local dspace = dsp and (dsp.spaces["data"] or dsp.spaces[":data"]) or nil
print("[p58] dspace=" .. tostring(dspace ~= nil))

-- The PCI wrapper exposes nothing (probe54), but the inner voodoo device may: voodoo.cpp keeps
-- m_swaps / m_triangles / m_reg_writes counters, they are just not save states.
for _, tag in ipairs({ ":voodoo0:voodoo", ":voodoo0", ":k033906_1", ":konppc" }) do
  local d = mame.devices[tag]
  local n = 0
  if d then pcall(function() for _ in pairs(d.state) do n = n + 1 end end) end
  local sp = d and (d.spaces["data"] or d.spaces["program"] or d.spaces[":3dfx"]) or nil
  print(string.format("[p58] device %-18s present=%s states=%d space=%s", tag, tostring(d ~= nil), n, tostring(sp ~= nil)))
end

if dspace then
  for _, r in ipairs(ranges) do
    local s = stats[r.name]
    local okw = pcall(function()
      dspace:install_write_tap(r.lo, r.hi, "w_" .. r.name, function(offset, data, mask)
        s.writes = s.writes + 1
        s.offsets[offset] = (s.offsets[offset] or 0) + 1
        s.values[data] = (s.values[data] or 0) + 1
        if #s.sample < 8 then
          s.sample[#s.sample + 1] = string.format("f%d +%X=%08X", frames, offset - r.lo, data)
        end
      end)
    end)
    local okr = pcall(function()
      dspace:install_read_tap(r.lo, r.hi, "r_" .. r.name, function(offset, data, mask)
        s.reads = s.reads + 1
        if #s.sample < 8 then
          s.sample[#s.sample + 1] = string.format("f%d +%X r=%08X", frames, offset - r.lo, data or 0)
        end
        return data
      end)
    end)
    print(string.format("[p58] tap %-8s write=%s read=%s", r.name, tostring(okw), tostring(okr)))
  end
end

local function tick()
  frames = frames + 1
  if frames % 500 == 0 then
    for _, r in ipairs(ranges) do
      local s = stats[r.name]
      print(string.format("[p58] f=%d %-8s r=%d w=%d", frames, r.name, s.reads, s.writes))
    end
  end
  if frames == 2400 then
    for _, r in ipairs(ranges) do
      local s = stats[r.name]
      local ok = {}
      for k in pairs(s.offsets) do ok[#ok + 1] = k end
      table.sort(ok)
      local vk = {}
      for k in pairs(s.values) do vk[#vk + 1] = k end
      table.sort(vk, function(a, b) return s.values[a] > s.values[b] end)
      print(string.format("[p58] --- %s r=%d w=%d distinctOffsets=%d", r.name, s.reads, s.writes, #ok))
      for i = 1, math.min(#ok, 8) do
        print(string.format("[p58]     +%06X x%d", ok[i] - r.lo, s.offsets[ok[i]]))
      end
      for i = 1, math.min(#vk, 6) do
        print(string.format("[p58]     value %08X x%d", vk[i], s.values[vk[i]]))
      end
      print("[p58]     sample: " .. table.concat(s.sample, " "))
    end
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p58") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p58") end) end
print("[p58] hook ok=" .. tostring(hooked))
