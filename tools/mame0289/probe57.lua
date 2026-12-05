-- probe57.lua: the command stream itself, from the DSP side.
--
-- probe54 found the SHARC's I0 register sitting in the PowerPC's PCI aperture (0x2480058, i.e.
-- 0x2400000-0x27FFFFF, the range hornet_state::sharc_map hands to k033906) in 1798 of 14995
-- samples, with I1 in the CG shared RAM (0x400022). That says where the firmware points, not what
-- it writes.
--
-- The PowerPC is DRC-compiled on this driver, so taps on its spaces are blind (see the doc's note
-- on ppcdrc_add_fastram). The SHARC is a plain interpreter, so a tap on :dsp1's data space should
-- fire. If the Voodoo is being fed, writes land in 0x2400000-0x27FFFFF and their offsets are the
-- Voodoo's 16 MB BAR (`add_map(16*1024*1024, M_MEM|M_PREF, *m_voodoo, core_map)` in
-- voodoo_pci.cpp). Voodoo 1's core_map puts:
--
--   0x00000-0x3FFFF  FBI/TMU register blocks (0x000-0x7FF decoded, FIFO writes from 0x400)
--   0x40000-0x7FFFF  texture memory (TMU, 4 MB here via set_tmumem(4,0))
--   0x80000-...      linear framebuffer (2 MB here via set_fbmem(2))
--
-- so the offsets in the tap output say which of the three the firmware drives.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60
--                                        -autoboot_script probe57.lua

local mame = manager.machine
local dsp = mame.devices[":dsp1"]
local wins = { lo = 0x2400000, hi = 0x27FFFFF }

local frames = 0
local writes, reads = 0, 0
local byRegion = {}
local firstWrites = {}
local offsets = {}
local values = {}
local taps = { write = false, read = false }

local function region(a)
  local off = a - wins.lo
  if off < 0x40000 then return "fbi/tmu regs+" end
  if off < 0x80000 then return "texture 0x40000..0x7FFFF" end
  if off < 0x180000 then return "lfb 0x80000.." end
  return "high " .. string.format("0x%X", off)
end

if dsp then
  local dspace = dsp.spaces["data"] or dsp.spaces[":data"] or nil
  if dspace then
    taps.write = pcall(function()
      dspace:install_write_tap(wins.lo, wins.hi, "pci_w", function(offset, data, mask)
        writes = writes + 1
        local r = region(offset)
        byRegion[r] = (byRegion[r] or 0) + 1
        offsets[offset] = (offsets[offset] or 0) + 1
        values[data] = (values[data] or 0) + 1
        if #firstWrites < 24 then
          firstWrites[#firstWrites + 1] = string.format("f%d +%06X=%08X&%X", frames, offset - wins.lo, data, mask)
        end
      end)
    end)
    taps.read = pcall(function()
      dspace:install_read_tap(wins.lo, wins.hi, "pci_r", function(offset, data, mask)
        reads = reads + 1
        return data
      end)
    end)
  end
  local names = {}
  for k in pairs(dsp.spaces) do names[#names + 1] = k end
  print("[p57] dsp spaces: " .. table.concat(names, " "))
else
  print("[p57] no :dsp1")
end
print("[p57] taps write=" .. tostring(taps.write) .. " read=" .. tostring(taps.read))

local function tick()
  frames = frames + 1
  if frames % 600 == 0 then
    print(string.format("[p57] f=%d pciWrites=%d pciReads=%d", frames, writes, reads))
  end
  if frames == 3300 then
    local names = {}
    for r in pairs(byRegion) do names[#names + 1] = r end
    table.sort(names)
    for _, r in ipairs(names) do print(string.format("[p57] region %-24s %d", r, byRegion[r])) end
    local ok = {}
    for k in pairs(offsets) do ok[#ok + 1] = k end
    table.sort(ok)
    print("[p57] distinct offsets: " .. #ok)
    for i = 1, math.min(#ok, 24) do
      print(string.format("[p57]   +%06X x%d", ok[i] - wins.lo, offsets[ok[i]]))
    end
    local vk = {}
    for k in pairs(values) do vk[#vk + 1] = k end
    table.sort(vk, function(a, b) return values[a] > values[b] end)
    print("[p57] top values:")
    for i = 1, math.min(#vk, 16) do
      print(string.format("[p57]   %08X x%d", vk[i], values[vk[i]]))
    end
    print("[p57] first writes: " .. table.concat(firstWrites, "  "))
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p57") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p57") end) end
print("[p57] hook ok=" .. tostring(hooked))
