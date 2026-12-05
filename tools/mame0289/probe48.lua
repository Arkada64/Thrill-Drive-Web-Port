-- probe48.lua: is the SPU window mapped, and does the game ever execute the link code?
--
-- probe47 found 0 accesses to 0x40000000-0x4000000F over 4,800 frames, EXISR = 0 every frame, and
-- EXIER = 0x00000010 (EXT0, the vblank pin). That is only conclusive if the window is mapped at all:
-- hornet does `m_maincpu->set_addrmap(AS_PROGRAM, &hornet_state::hornet_map)`, and hornet_map has no
-- 0x40000000 entry, so the SPU map that ppc4xx installs (`internal_ppc4xx`) may have been replaced.
-- Two checks:
--
--   1. Write a byte to an unused SPU register offset (0x0A) and read it back. ppc4xx_spu_w stores
--      unknown offsets in m_spu.regs, so 0x5A coming back proves the device is behind the address;
--      0xFF coming back means the access never reached it (unmapped or floating bus).
--   2. Sample the PC far more often than once a frame (emu.register_periodic). The link's whole job
--      is short - 0x40-byte frames at 115200 baud are a few milliseconds - so a per-frame sample
--      could miss a handler that ran and returned. PC hits in 0x800A7000-0x800A8FFF would name the
--      driver directly; the idle loop is 0x800022B0/0x8008A71C.
--
-- The taps are installed before the mapping test, so its two accesses are counted and printed
-- separately rather than being mistaken for game traffic.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 75
--                                        -autoboot_script probe48.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local spuReads, spuWrites = 0, 0
local driverHits, samples = 0, 0
local pcHistogram = {}
local firsts = {}
local mappingTested = false

local function state(name)
  local ok, entry = pcall(function() return cpu.state[name] end)
  if not ok or entry == nil then return nil end
  local ok2, v = pcall(function() return entry.value end)
  if ok2 and type(v) == "number" then return v end
  return nil
end

local function pc()
  return state("PC") or 0xFFFFFFFF
end

local function note(key, text)
  if not firsts[key] then
    firsts[key] = text
    print("[p48] first " .. key .. ": " .. text)
  end
end

pcall(function()
  sp:install_read_tap(0x40000000, 0x4000000F, "p48spur", function(off, data, mask)
    spuReads = spuReads + 1
    note("spu-read", string.format("f%d %08X -> %02X pc=%08X", frames, 0x40000000 + off, data & 0xFF, pc()))
    return data
  end)
  sp:install_write_tap(0x40000000, 0x4000000F, "p48spuw", function(off, data, mask)
    spuWrites = spuWrites + 1
    note("spu-write", string.format("f%d %08X <- %02X pc=%08X", frames, 0x40000000 + off, data & 0xFF, pc()))
    return data
  end)
end)

-- sub-frame PC sampling --------------------------------------------------------------------
local periodicOk = pcall(function()
  emu.register_periodic(function()
    samples = samples + 1
    local p = pc()
    local page = string.format("%08X", p & 0xFFFFF000)
    pcHistogram[page] = (pcHistogram[page] or 0) + 1
    if p >= 0x800A7000 and p <= 0x800A8FFF then
      driverHits = driverHits + 1
      note("driver-pc", string.format("f%d pc=%08X", frames, p))
    end
  end)
end)
print("[p48] periodic pc sampling ok=" .. tostring(periodicOk))

local function mappingTest()
  mappingTested = true
  local before = spuWrites + spuReads
  local okw = pcall(function() sp:write_u8(0x4000000A, 0x5A) end)
  local okr, v = pcall(function() return sp:read_u8(0x4000000A) end)
  print(string.format(
    "[p48] mapping test f=%d: write ok=%s read ok=%s value=%s  (these %d accesses are the only spu traffic so far)",
    frames, tostring(okw), tostring(okr), okr and string.format("%02X", v) or "failed", spuWrites + spuReads - before))
  -- other registers, for the record: line status, rx/tx command, buffer
  for _, off in ipairs({ 0x00, 0x07, 0x08, 0x09 }) do
    local ok2, v2 = pcall(function() return sp:read_u8(0x40000000 + off) end)
    print(string.format("[p48]   spu[%02X] = %s", off, ok2 and string.format("%02X", v2) or "read failed"))
  end
end

local function report(tag)
  print(string.format("[p48] %s f=%d spu r=%d w=%d driverPcHits=%d periodicSamples=%d pc=%08X exisr=%s exier=%s",
    tag, frames, spuReads, spuWrites, driverHits, samples, pc(),
    string.format("%08X", state("EXISR") or 0), string.format("%08X", state("EXIER") or 0)))
end

local function tick()
  frames = frames + 1
  if frames % 600 == 0 then
    report("mark")
  end
  if frames == 900 then mappingTest() end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p48") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p48") end) end
print("[p48] hook ok=" .. tostring(hooked))

local function finalDump()
  report("final")
  print("[p48] mapping tested=" .. tostring(mappingTested))
  local keys = {}
  for k in pairs(pcHistogram) do keys[#keys + 1] = k end
  table.sort(keys, function(a, b) return pcHistogram[a] > pcHistogram[b] end)
  for i = 1, math.min(#keys, 15) do
    print(string.format("[p48] pc page %s sampled %d times", keys[i], pcHistogram[keys[i]]))
  end
  local fkeys = {}
  for k in pairs(firsts) do fkeys[#fkeys + 1] = k end
  table.sort(fkeys)
  for _, k in ipairs(fkeys) do print("[p48] first " .. k .. ": " .. firsts[k]) end
end

pcall(function() emu.register_stop(finalDump) end)
