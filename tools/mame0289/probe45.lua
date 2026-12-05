-- probe45.lua: read the SHARC DMA status register, then watch it over time.
--
-- probe44 shows the convention: a read at 0x6E fails with "Unimplemented IOP reg 6E", so the data
-- space passes byte offsets straight through to iop_r, and sharc.cpp's switch on 0x37 is reached
-- at byte address 0x37 (not 0x37*2). 0x37 returns m_core->dma_status, one bit per channel, where
-- a set bit means that channel is busy.
--
-- Channel 6/7 are the external-port channels (their control registers are IOP 0x1c/0x1d), which is
-- the only route by which DMA could reach CG shared RAM at 0x400000. A status that stays 0 means
-- the controller is idle and every shared-RAM change came from the DSP's own stores (or the host).
--
-- Runs under: mame -autoboot_script probe45.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 30

local mame = manager.machine
local dsp = mame.devices[":dsp1"]
local dspace = dsp.spaces["data"]

local frames = 0
local last = nil
local seen = {}
local sampleCount, nonzeroSamples = 0, 0

local function reg(name)
  local ok, v = pcall(function() return dsp.state[name].value end)
  if ok then return v end
  return nil
end

local function readStatus()
  for _, w in ipairs({ "read_u16", "read_u32", "read_u8" }) do
    local ok, v = pcall(function() return dspace[w](dspace, 0x37) end)
    if ok and type(v) == "number" then return v, w end
  end
  return nil, nil
end

local function tick()
  frames = frames + 1
  if frames % 10 == 0 then
    local v, how = readStatus()
    if v ~= nil then
      sampleCount = sampleCount + 1
      if v ~= 0 then nonzeroSamples = nonzeroSamples + 1 end
      seen[v] = (seen[v] or 0) + 1
      if v ~= last then
        print(string.format("[p45] f=%d dma_status=%04X via %s (nonzero samples so far %d/%d) pc=%05X",
          frames, v, how, nonzeroSamples, sampleCount, reg("PC") or 0))
        last = v
      end
    elseif frames % 300 == 0 then
      print(string.format("[p45] f=%d dma_status unreadable", frames))
    end
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p45") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p45") end) end
print("[p45] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    local parts = {}
    for v, n in pairs(seen) do parts[#parts + 1] = string.format("%04X x%d", v, n) end
    table.sort(parts)
    print(string.format("[p45] stop f=%d samples=%d nonzero=%d values: %s",
      frames, sampleCount, nonzeroSamples, table.concat(parts, " ")))
  end)
end)
