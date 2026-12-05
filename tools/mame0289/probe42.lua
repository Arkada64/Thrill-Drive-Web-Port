-- probe42.lua: is the SHARC's DMA controller doing anything?
--
-- sharc.cpp implements the DMA registers as IOP registers in the DSP's data space
-- (map(0x00000, 0x000ff)):
--
--   case 0x1c: dma[6].control = data; if (data & 1) sharc_iop_delayed_w(...)   // write only
--   case 0x1d: dma[7].control = data; if (data & 1) sharc_iop_delayed_w(...)   // write only
--   case 0x37: return m_core->dma_status;                                       // readable
--
-- dma_status has one bit per channel: bit N set means channel N is busy. Channel 6 and 7 are the
-- external-port channels, which is the only way DMA could reach CG shared RAM at 0x400000.
--
-- The data space here is 16-bit wide (the external bus is), so IOP register 0x37 sits at byte
-- address 0x6E; 0xDC is tried as well in case this core is configured 32-bit. Reads of IOP
-- registers that are not implemented throw a fatal error inside the CPU, so each read is wrapped
-- and the run is short - if this aborts, the sibling probe still has the data.
--
-- Runs under: mame -autoboot_script probe42.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 20

local mame = manager.machine
local dsp = mame.devices[":dsp1"]
local dspace = dsp.spaces["data"]

local frames = 0
local lastStatus = nil
local seen = {}

local function reg(name)
  local ok, v = pcall(function() return dsp.state[name].value end)
  if ok then return v end
  return nil
end

local function tryRead(addr, width)
  local fn = width == 32 and "read_u32" or "read_u16"
  local ok, v = pcall(function() return dspace[fn](dspace, addr) end)
  if ok then return v end
  return nil
end

local function tick()
  frames = frames + 1
  if frames % 50 == 0 then
    local s16 = tryRead(0x6E, 16)
    local s32 = tryRead(0xDC, 32)
    local status = s16 or s32
    if status ~= nil then
      seen[tostring(status)] = (seen[tostring(status)] or 0) + 1
      if status ~= lastStatus then
        print(string.format("[p42] f=%d dma_status=%s (%04X) dspPC=%05X", frames, tostring(status),
          status or 0, reg("PC") or 0))
        lastStatus = status
      end
    elseif frames % 200 == 0 then
      print(string.format("[p42] f=%d dma_status unreadable (16=%s 32=%s) dspPC=%05X", frames,
        tostring(s16), tostring(s32), reg("PC") or 0))
    end
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p42") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p42") end) end
print("[p42] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    local parts = {}
    for v, n in pairs(seen) do parts[#parts + 1] = v .. " x" .. n end
    table.sort(parts)
    print("[p42] stop f=" .. frames .. " dma_status values: " .. table.concat(parts, " "))
  end)
end)
