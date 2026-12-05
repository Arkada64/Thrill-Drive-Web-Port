-- probe43.lua: attribute the shared-RAM traffic without trusting a single tap.
--
-- The taps on this machine are demonstrably unreliable in places (the PPC's work-RAM tap is blind
-- through ppcdrc fast RAM, and probe41 showed a tap missing a write it should have seen), so the
-- writer has to be identified from memory content, not from counters.
--
-- konppc gives a clean way to do that: the host sees one bank, the DSP sees the other.
--
--   host: m_dsp_shared_ram[offset + bank*DSP_BANK_SIZE_WORD]        offset in dwords
--   dsp:  m_dsp_shared_ram[(offset>>1) + ((bank^1)*DSP_BANK_SIZE_WORD)]   offset in 16-bit words
--
-- So with bank=0 - which is what the boot's comm writes leave it at, since they set bits 16/17 and
-- never bit 24 - the host window 0x78000000+0x0000..0x3FFF is array[0..0x3FFF] and the DSP window
-- 0x400000+0x0000..0xFFFF is array[0x4000..0x7FFF]. Two disjoint halves, one per side.
--
-- Therefore: whichever side's window changes between two frames is the side doing the writing.
-- This dumps both at frames 1200 and 3400, so the comparison is a plain file diff.
--
-- Runs under: mame -autoboot_script probe43.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 60

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local dsp = mame.devices[":dsp1"]
local sp = cpu.spaces["program"]
local dspace = dsp.spaces["data"]

local frames = 0

local function reg(name)
  local ok, v = pcall(function() return dsp.state[name].value end)
  if ok then return v end
  return nil
end

-- big-endian bytes, so the dumps are comparable to the ones already taken
local function put32(f, v)
  f:write(string.char(math.floor(v / 16777216) % 256, math.floor(v / 65536) % 256,
    math.floor(v / 256) % 256, v % 256))
end

local function put16(f, v)
  f:write(string.char(math.floor(v / 256) % 256, v % 256))
end

local function dumpHost(name)
  local f = assert(io.open("dumps/" .. name, "wb"))
  local n = 0
  for o = 0, 0x3FFF do
    local ok, v = pcall(function() return sp:read_u32(0x78000000 + o * 4) end)
    if ok then put32(f, v); n = n + 1 end
  end
  f:close()
  print(string.format("[p43] %s host words=%d f=%d", name, n, frames))
end

local function dumpDsp(name)
  local f = assert(io.open("dumps/" .. name, "wb"))
  local n, nonzero = 0, 0
  for o = 0, 0x7FFF do
    local ok, v = pcall(function() return dspace:read_u16(0x400000 + o * 2) end)
    if ok then
      put16(f, v); n = n + 1
      if v ~= 0 then nonzero = nonzero + 1 end
    end
  end
  f:close()
  print(string.format("[p43] %s dsp halves=%d nonzero=%d f=%d pc=%05X", name, n, nonzero, frames, reg("PC") or 0))
end

local function tick()
  frames = frames + 1
  if frames == 1200 then
    dumpHost("host43_a.bin")
    dumpDsp("dsp43_a.bin")
  elseif frames == 3400 then
    dumpHost("host43_b.bin")
    dumpDsp("dsp43_b.bin")
  end
  if frames % 300 == 0 then
    print(string.format("[p43] f=%d dspPC=%05X", frames, reg("PC") or 0))
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p43") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p43") end) end
print("[p43] hook ok=" .. tostring(ok))
