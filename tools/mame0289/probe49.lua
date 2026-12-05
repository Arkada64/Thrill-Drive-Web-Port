-- probe49.lua: is 0x40000000 the SPU here, or something else - and does anything write SysReg0?
--
-- probe48 wrote 0x5A to 0x4000000A and read back 0xFF, while 0x40000000 read 0x06 and 0x40000007/08/09
-- read 0x00. An unmapped window would be uniformly 0xFF, and a live ppc4xx SPU would keep the 0x5A,
-- so neither explanation fits and the address needs identifying before "0 accesses" means anything.
-- Three questions, in one run:
--
--   1. Does 0x40000000 alias work RAM? hornet's PPC403GA runs with BAT translation, the board ignores
--      address bits (handlers `ba 0xFFF80100` execute at 0x7FF80100, `0x800A7E54` at file offset
--      0xA7E54), so 0x4000xxxx may well land on 0x0000xxxx. Test: write a byte through 0x400001xx and
--      read it back through 0x000001xx, and the other way round. A control read of 0x50000000 shows
--      what this build returns for an address nothing decodes.
--
--   2. Is the SysReg0 tap live? 0x800A7FF0 writes 0x7D010003 unconditionally (`or r9,r9,r10` at
--      0x800A8054, `stb r8,[r7-12141]` at 0x800A8060) and 0x800A7E54 writes it too, so a single
--      write there proves one of them ran. Tap the whole 0x7D010000 window and count per offset:
--      the watchdog (`+6`) is written every `udelay` pass, so a large total with offset 3 at zero
--      proves the tap is live and the JVS driver silent, rather than the tap being dead.
--
--   3. Which input ports are read at all? Tap 0x7D000000-0x7D00FFFF per offset: probe33 measured 0
--      reads of 0x7D000002 (IN2, the JVSTXEN strap) and a handful of offsets 0/4.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe49.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local spuReads, spuWrites = 0, 0
local sysWTotal, sysW3 = 0, 0
local sysRTotal = 0
local sysRByOffset = {}
local sysWByOffset = {}
local firstSysW3 = {}
local exisrSeen, exierSeen = {}, {}
local aliasTested = false

local function state(name)
  local ok, entry = pcall(function() return cpu.state[name] end)
  if not ok or entry == nil then return nil end
  local ok2, v = pcall(function() return entry.value end)
  if ok2 and type(v) == "number" then return v end
  return nil
end

local function hex(v) return string.format("%08X", v or 0) end

-- taps --------------------------------------------------------------------------------------
pcall(function()
  sp:install_read_tap(0x40000000, 0x4000000F, "p49spur", function(off, data, mask)
    spuReads = spuReads + 1
    if spuReads <= 8 then
      print(string.format("[p49] f%d SPU read %08X -> %02X pc=%s", frames, 0x40000000 + off, data & 0xFF, hex(state("PC"))))
    end
    return data
  end)
  sp:install_write_tap(0x40000000, 0x4000000F, "p49spuw", function(off, data, mask)
    spuWrites = spuWrites + 1
    if spuWrites <= 8 then
      print(string.format("[p49] f%d SPU write %08X <- %02X pc=%s", frames, 0x40000000 + off, data & 0xFF, hex(state("PC"))))
    end
    return data
  end)
end)

pcall(function()
  sp:install_write_tap(0x7D010000, 0x7D01FFFF, "p49sysw", function(off, data, mask)
    sysWTotal = sysWTotal + 1
    local o = (off & 0xFFFF)
    sysWByOffset[o] = (sysWByOffset[o] or 0) + 1
    if o == 3 then
      sysW3 = sysW3 + 1
      if #firstSysW3 < 8 then
        firstSysW3[#firstSysW3 + 1] = string.format("f%d <- %02X pc=%s", frames, data & 0xFF, hex(state("PC")))
      end
    end
    return data
  end)
  sp:install_read_tap(0x7D000000, 0x7D00FFFF, "p49sysr", function(off, data, mask)
    sysRTotal = sysRTotal + 1
    local o = (off & 0xFFFF)
    sysRByOffset[o] = (sysRByOffset[o] or 0) + 1
    return data
  end)
end)

local function record(tbl, v)
  local k = hex(v)
  if tbl[k] == nil then
    tbl[k] = { n = 0, first = frames }
    print(string.format("[p49] f%d new value %s", frames, k))
  end
  tbl[k].n = tbl[k].n + 1
end

-- 0x4000xxxx vs 0x0000xxxx ----------------------------------------------------------------
local function readBack(addr)
  local ok, v = pcall(function() return sp:read_u8(addr) end)
  if ok and type(v) == "number" then return string.format("%02X", v) end
  return "fail"
end

local function aliasTest()
  aliasTested = true
  print(string.format("[p49] --- alias test f=%d ---", frames))
  print(string.format("[p49] before: 0x40000000=%s 0x00000000=%s 0x4000000A=%s 0x0000000A=%s",
    readBack(0x40000000), readBack(0x00000000), readBack(0x4000000A), readBack(0x0000000A)))
  print(string.format("[p49] control: 0x50000000=%s 0x74000800=%s 0x7D000000=%s 0x7D000002=%s",
    readBack(0x50000000), readBack(0x74000800), readBack(0x7D000000), readBack(0x7D000002)))

  pcall(function() sp:write_u8(0x40000111, 0xA5) end)
  print(string.format("[p49] wrote A5 to 0x40000111: 0x40000111=%s 0x00000111=%s",
    readBack(0x40000111), readBack(0x00000111)))

  pcall(function() sp:write_u8(0x00000222, 0x3C) end)
  print(string.format("[p49] wrote 3C to 0x00000222: 0x40000222=%s 0x00000222=%s",
    readBack(0x40000222), readBack(0x00000222)))

  pcall(function() sp:write_u8(0x0000000A, 0x77) end)
  print(string.format("[p49] wrote 77 to 0x0000000A: 0x0000000A=%s 0x4000000A=%s",
    readBack(0x0000000A), readBack(0x4000000A)))
end

local function report(tag)
  print(string.format("[p49] %s f=%d spu r=%d w=%d sysW total=%d off3=%d sysR total=%d pc=%s exisr=%s exier=%s",
    tag, frames, spuReads, spuWrites, sysWTotal, sysW3, sysRTotal,
    hex(state("PC")), hex(state("EXISR")), hex(state("EXIER"))))
end

local function tick()
  frames = frames + 1
  record(exisrSeen, state("EXISR") or 0)
  record(exierSeen, state("EXIER") or 0)
  if frames == 700 then aliasTest() end
  if frames % 300 == 0 then report("mark") end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p49") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p49") end) end
print("[p49] hook ok=" .. tostring(hooked))

pcall(function()
  emu.register_stop(function()
    report("final")
    print("[p49] alias tested=" .. tostring(aliasTested))

    local function dumpOffsets(tbl, label, limit)
      local keys = {}
      for k in pairs(tbl) do keys[#keys + 1] = k end
      table.sort(keys, function(a, b) return tbl[a] > tbl[b] end)
      local parts = {}
      for i = 1, math.min(#keys, limit) do
        parts[#parts + 1] = string.format("+%02X=%d", keys[i], tbl[keys[i]])
      end
      print("[p49] " .. label .. ": " .. table.concat(parts, " "))
    end
    dumpOffsets(sysWByOffset, "sysreg write offsets", 10)
    dumpOffsets(sysRByOffset, "sysreg read offsets", 10)

    local function dumpVals(tbl, label)
      local keys = {}
      for k in pairs(tbl) do keys[#keys + 1] = k end
      table.sort(keys)
      local parts = {}
      for _, k in ipairs(keys) do
        parts[#parts + 1] = string.format("%s x%d from f%d", k, tbl[k].n, tbl[k].first)
      end
      print("[p49] " .. label .. ": " .. table.concat(parts, "  "))
    end
    dumpVals(exisrSeen, "EXISR")
    dumpVals(exierSeen, "EXIER")
    if #firstSysW3 > 0 then print("[p49] sysreg0 writes: " .. table.concat(firstSysW3, "  ")) end
  end)
end)
