-- probe40.lua: is the shared-RAM growth progressive writes, or one bank flip?
--
-- Both write taps report zero (host at 0x78000000, DSP data at 0x400000) yet the host-visible
-- window went from 6535 to 15006 non-zero words between frames 1200 and 3400. Before believing
-- that, note what a bank flip would look like: konppc keeps two 0x4000-word banks in one array and
-- the host sees `bank`, the DSP `bank ^ 1` (konppc.cpp: `offset + bank*DSP_BANK_SIZE_WORD` versus
-- `(offset>>1) + ((bank^1)*DSP_BANK_SIZE_WORD)`). A single change of bank bit 24 would swap the
-- whole window at one frame, with nothing written at all.
--
-- The two cases are distinguishable by timing:
--   * writes   -> the non-zero count climbs gradually, a few words at a time
--   * bank flip-> the count jumps at a single frame and the content changes wholesale
--
-- So this probe counts non-zero words in the host window every 25 frames and prints whenever the
-- count changes, then dumps both views (host 0x78000000, DSP data 0x400000) at frames 1200 and
-- 3400 for an offline comparison. The DSP's PC is also sampled, since a frozen PC and a moving
-- window would rule out DSP code as the writer.
--
-- Runs under: mame -autoboot_script probe40.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 60

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local dsp = mame.devices[":dsp1"]
local sp = cpu.spaces["program"]
local dspace = dsp.spaces["data"]

local frames = 0
local lastCount = nil
local dspPcs, dspPcChanges = {}, 0
local lastPc = nil

local function reg(name)
  local ok, v = pcall(function() return dsp.state[name].value end)
  if ok then return v end
  return nil
end

local function hostCount()
  local n = 0
  for o = 0, 0x3FFF do
    local v = select(2, pcall(function() return sp:read_u32(0x78000000 + o * 4) end))
    if type(v) == "number" and v ~= 0 then n = n + 1 end
  end
  return n
end

local function dumpWords(name, base, words, space)
  local f = assert(io.open("dumps/" .. name, "wb"))
  local written = 0
  for o = 0, words - 1 do
    local ok, v = pcall(function() return space:read_u32(base + o * 4) end)
    if ok then
      local b = { math.floor(v / 16777216) % 256, math.floor(v / 65536) % 256, math.floor(v / 256) % 256, v % 256 }
      f:write(string.char(table.unpack(b)))
      written = written + 4
    end
  end
  f:close()
  print(string.format("[p40] %s written (%d bytes) f=%d", name, written, frames))
end

local function tick()
  frames = frames + 1

  local pc = reg("PC")
  if pc ~= nil then
    if lastPc ~= nil and pc ~= lastPc then dspPcChanges = dspPcChanges + 1 end
    dspPcs[pc] = (dspPcs[pc] or 0) + 1
    lastPc = pc
  end

  if frames % 25 == 0 then
    local n = hostCount()
    if lastCount == nil or n ~= lastCount then
      print(string.format("[p40] f=%d host non-zero=%d (was %s) dspPC=%05X pcChanges=%d",
        frames, n, tostring(lastCount), pc or 0, dspPcChanges))
      lastCount = n
    end
  end

  if frames == 1200 then
    dumpWords("host40_a.bin", 0x78000000, 0x4000, sp)
    dumpWords("dsp40_a.bin", 0x400000, 0x8000, dspace)
  end
  if frames == 3400 then
    dumpWords("host40_b.bin", 0x78000000, 0x4000, sp)
    dumpWords("dsp40_b.bin", 0x400000, 0x8000, dspace)
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p40") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p40") end) end
print("[p40] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    local n = 0
    for _, c in pairs(dspPcs) do n = n + c end
    local top = {}
    for a, c in pairs(dspPcs) do top[#top + 1] = { a, c } end
    table.sort(top, function(x, y) return x[2] > y[2] end)
    local parts = {}
    for i = 1, math.min(6, #top) do parts[#parts + 1] = string.format("%05X x%d", top[i][1], top[i][2]) end
    print(string.format("[p40] dsp samples=%d distinct=%d pcChanges=%d top: %s",
      n, #top, dspPcChanges, table.concat(parts, " ")))
  end)
end)
