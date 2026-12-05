-- probe47.lua: does the game ever run the JVS link code at 0x800A8140 / 0x800A7FF0?
--
-- The question: 0x800A7E54 (serial transmit interrupt) is only reachable if something arms the link
-- first - 0x800A8140 starts a transmit (DMASR=0x00111010, TX_COMMAND=0xF0 at 0x40000008,
-- EXIER |= 0x00100000, state 1, DMACR3=0xFFFFD380) and 0x800A7FF0 resets it and sets JVSTXEN.
-- Those DCR writes are invisible to a memory tap, but three things are not:
--
--   1. The SPU register window 0x40000000-0x4000000F. It is inside the CPU (ppccom.cpp:
--      internal_ppc4xx maps it to ppc4xx_spu_r/w), and no other code in this driver touches it, so a
--      single access proves the link code ran. This also answers a question we never asked: whether
--      hornet's `m_maincpu->set_addrmap(AS_PROGRAM, hornet_map)` hides that internal map, because
--      if the address is unmapped the tap stays silent no matter what the game does.
--   2. EXISR (DCR 0x40), exposed to Lua as cpu.state["EXISR"]. DMA3 (0x00100000) is level-driven
--      from `DMACR3.CIE && (DMASR & 0x11000000)`, and the transmit handler's DMASR write (0x1000)
--      clears nothing (bit 12 is outside the writable mask 0xfff80070), so once a transfer has
--      completed the bit stays latched - a per-frame sample cannot miss it. Sampled every frame.
--   3. Writes to System Register 0 (0x7D010003), which carry JVSTXEN. 0x800A7FF0 sets the bit,
--      0x800A7E54 clears it, and the boot's own writes are over by frame 600, so the count after
--      the boot isolates the link.
--
-- Also counted: reads of 0x7D000002 (IN2), the JVSTXEN strap read, which probe33 measured as 0 over
-- 6,000 frames.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 90
--                                        -autoboot_script probe47.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local stats = {
  spuReads = 0, spuWrites = 0, sysreg0Writes = 0, in2Reads = 0,
}
local firsts = {}
local exisr = {}
local exier = {}
local pcSamples = {}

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
    print("[p47] first " .. key .. ": " .. text)
  end
end

-- 1. the SPU window ---------------------------------------------------------------------------
local ok = pcall(function()
  sp:install_read_tap(0x40000000, 0x4000000F, "p47spur", function(off, data, mask)
    stats.spuReads = stats.spuReads + 1
    note("spu-read", string.format("f%d %08X -> %02X&%02X pc=%08X",
      frames, 0x40000000 + off, data & 0xFF, mask & 0xFF, pc()))
    return data
  end)
  sp:install_write_tap(0x40000000, 0x4000000F, "p47spuw", function(off, data, mask)
    stats.spuWrites = stats.spuWrites + 1
    note("spu-write", string.format("f%d %08X <- %02X&%02X pc=%08X",
      frames, 0x40000000 + off, data & 0xFF, mask & 0xFF, pc()))
    return data
  end)
end)
print("[p47] spu taps ok=" .. tostring(ok))

-- 2. System Register 0 and IN2 -----------------------------------------------------------------
pcall(function()
  sp:install_write_tap(0x7D010003, 0x7D010003, "p47sys0", function(off, data, mask)
    stats.sysreg0Writes = stats.sysreg0Writes + 1
    if stats.sysreg0Writes <= 12 then
      note("sysreg0-" .. stats.sysreg0Writes, string.format("f%d <- %02X&%02X pc=%08X",
        frames, data & 0xFF, mask & 0xFF, pc()))
    end
    return data
  end)
  sp:install_read_tap(0x7D000002, 0x7D000002, "p47in2", function(off, data, mask)
    stats.in2Reads = stats.in2Reads + 1
    note("in2-read", string.format("f%d -> %02X pc=%08X", frames, data & 0xFF, pc()))
    return data
  end)
end)

local function record(tbl, value)
  local key = string.format("%08X", value)
  if tbl[key] == nil then
    tbl[key] = { count = 0, first = frames }
    print(string.format("[p47] f%d new value %s", frames, key))
  end
  tbl[key].count = tbl[key].count + 1
end

local function report(tag)
  print(string.format(
    "[p47] %s f=%d spu r=%d w=%d sysreg0w=%d in2r=%d pc=%08X exisr=%s exier=%s",
    tag, frames, stats.spuReads, stats.spuWrites, stats.sysreg0Writes, stats.in2Reads, pc(),
    string.format("%08X", state("EXISR") or 0), string.format("%08X", state("EXIER") or 0)))
end

local function tick()
  frames = frames + 1

  local s = state("EXISR")
  if s then record(exisr, s) end
  local e = state("EXIER")
  if e then record(exier, e) end

  if frames % 600 == 0 then
    report("mark")
    pcSamples[#pcSamples + 1] = string.format("f%d:%08X", frames, pc())
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p47") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p47") end) end
print("[p47] hook ok=" .. tostring(hooked))

pcall(function()
  emu.register_stop(function()
    report("stop")
    local function dump(tbl, label)
      local keys = {}
      for k in pairs(tbl) do keys[#keys + 1] = k end
      table.sort(keys)
      local parts = {}
      for _, k in ipairs(keys) do
        parts[#parts + 1] = string.format("%s x%d from f%d", k, tbl[k].count, tbl[k].first)
      end
      print("[p47] " .. label .. ": " .. table.concat(parts, "  "))
    end
    dump(exisr, "EXISR values")
    dump(exier, "EXIER values")
    print("[p47] pc samples: " .. table.concat(pcSamples, " "))

    -- Read the SPU registers last: this read itself goes through the space, so it would pollute the
    -- tap counts above. It also tells us whether the window is mapped at all (0xFF = unmapped/floating).
    for i = 0, 9 do
      local okr, v = pcall(function() return sp:read_u8(0x40000000 + i) end)
      print(string.format("[p47] spu[%X] = %s", i, okr and string.format("%02X", v) or "read failed"))
    end

    local keys = {}
    for k in pairs(firsts) do keys[#keys + 1] = k end
    table.sort(keys)
    for _, k in ipairs(keys) do print("[p47] first " .. k .. ": " .. firsts[k]) end
  end)
end)
