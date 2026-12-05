-- probe46.lua: is the SHARC DMA controller ever programmed?
--
-- probe45 read IOP 0x37 (m_core->dma_status, one bit per channel) and got 0x0000 - but it sampled
-- only every 10 frames, and a burst that moves a few thousand words at 36 MHz finishes in well
-- under a frame, so a busy window could hide between samples. Two tighter checks:
--
--   1. Sample dma_status every frame (not every 10) and print every distinct non-zero value.
--   2. Tap the DMA control registers themselves. From sharc.cpp, the only way a transfer starts is
--      a store to IOP 0x1c (channel 6) or 0x1d (channel 7) with bit 0 set, which calls
--      sharc_iop_delayed_w() and schedules the op. The per-channel index/modifier/count registers
--      live at 0x40-0x47 and 0x48-0x4f. So if the program ever arms DMA, there is a write in
--      0x18-0x1f or 0x40-0x4f, whatever the status sampling happens to catch.
--
-- Both halves of CG shared RAM demonstrably change (probe43), so this is the discriminating test:
-- DMA writes go through dm_write32 -> the data space -> konppc, i.e. into the DSP's own bank. If
-- DMA is idle and the DSP's bank still changes, the DSP core is storing; if neither DMA nor DSP
-- stores explain the host's bank, only the host is left, and the earlier "host writes nothing"
-- counters are simply blind.
--
-- Runs under: mame -autoboot_script probe46.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 30

local mame = manager.machine
local dsp = mame.devices[":dsp1"]
local dspace = dsp.spaces["data"]

local frames = 0
local dmaRegWrites = 0
local firstDma = {}
local statusSamples, statusNonzero = 0, 0
local statusValues = {}

local function reg(name)
  local ok, v = pcall(function() return dsp.state[name].value end)
  if ok then return v end
  return nil
end

pcall(function()
  dspace:install_write_tap(0x18, 0x1F, "p46dmac", function(off, data, mask)
    dmaRegWrites = dmaRegWrites + 1
    if #firstDma < 10 then
      firstDma[#firstDma + 1] = string.format("f%d IOP%02X<-%04X&%04X", frames, off, data & 0xFFFF, mask & 0xFFFF)
    end
    return data
  end)
  dspace:install_write_tap(0x40, 0x4F, "p46dmav", function(off, data, mask)
    dmaRegWrites = dmaRegWrites + 1
    if #firstDma < 10 then
      firstDma[#firstDma + 1] = string.format("f%d IOP%02X<-%04X&%04X", frames, off, data & 0xFFFF, mask & 0xFFFF)
    end
    return data
  end)
end)

local function readStatus()
  local ok, v = pcall(function() return dspace:read_u16(0x37) end)
  if ok and type(v) == "number" then return v end
  return nil
end

local function tick()
  frames = frames + 1

  local v = readStatus()
  if v ~= nil then
    statusSamples = statusSamples + 1
    statusValues[v] = (statusValues[v] or 0) + 1
    if v ~= 0 then
      statusNonzero = statusNonzero + 1
      if statusNonzero <= 6 then
        print(string.format("[p46] f=%d dma_status NONZERO %04X pc=%05X", frames, v, reg("PC") or 0))
      end
    end
  end

  if frames % 300 == 0 then
    print(string.format("[p46] f=%d statusSamples=%d nonzero=%d dmaRegWrites=%d pc=%05X",
      frames, statusSamples, statusNonzero, dmaRegWrites, reg("PC") or 0))
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p46") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p46") end) end
print("[p46] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    local parts = {}
    for val, n in pairs(statusValues) do parts[#parts + 1] = string.format("%04X x%d", val, n) end
    table.sort(parts)
    print(string.format("[p46] stop samples=%d nonzero=%d dmaRegWrites=%d values: %s",
      statusSamples, statusNonzero, dmaRegWrites, table.concat(parts, " ")))
    if #firstDma > 0 then print("[p46] dma reg writes: " .. table.concat(firstDma, "  ")) end
  end)
end)
