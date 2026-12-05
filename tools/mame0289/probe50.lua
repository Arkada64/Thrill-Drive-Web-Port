-- probe50.lua: what does 0x8008A78C actually do on the machine?
--
-- 0x8008A78C is the boot's init call at 0x80002238 (`bl 0x8008A78C`), the next one the port has
-- to implement. Disassembly says it clears a byte and a word, then:
--
--   8008a7b8  bl 0x8008A3C4    ; 64 times: 0x44 / 0x55 / 0x44 to 0x7D010005, udelay(15) between
--   8008a7cc  bl 0x8008A528    ; ramp from the table's current index to the requested level
--   8008a7d0  stw r31,[r30+260]; queue tail = 0
--   8008a7d4  stw r31,[r30+256]; queue head = 0
--
-- 0x7D010005 is System Register 1's neighbour - offset 5, the Sound Control Register in
-- hornet.cpp (0x40 MUTE1 0x10 ATCK1 0x04 MUTE0 0x01 ATCK0), a register MAME logs and ignores. So
-- the whole routine's observable behaviour is a pulse train on that byte. This probe measures it:
--
--   1. Every write to 0x7D010000-0x7D010007, counted per offset and, for offset 5, per PC - which
--      separates the muted primitive 0x8008A3C4 from the unmuted one 0x8008A42C. The 64 raw steps
--      at the top show up as one PC's count, the table ramp as the other's.
--   2. The small-data pointers, straight out of r2 (PPC state R0-R31 are exposed as CPU state
--      entries): [r2+4] the global block, [r2+2912] the current-level word, [r2+2916] the level ->
--      pulse-count table. Dumping the table settles what the ramp counts, instead of inferring it
--      from the total.
--   3. The byte at global+106, the level the second call site (0x800022E0) passes in.
--
--   Consistency check: writes to offset 5 should be 3 * (64 + table[target] - table[index]).
--
-- Reads through the space do not fire taps (probe44, re-confirmed by 48/49), so the SDA dump below
-- cannot pollute the counters.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 90
--                                        -autoboot_script probe50.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local counts = {}
local off5At = {}
local firstVals = {}
local dumpedAt = {}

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

local function rd8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return nil
end

local function rd32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return nil
end

-- 1. the sysreg write window ---------------------------------------------------------------
local tapOk = pcall(function()
  sp:install_write_tap(0x7D010000, 0x7D010007, "p50sys", function(off, data, mask)
    local o = off & 7
    counts[o] = (counts[o] or 0) + 1
    if o == 5 then
      local p = pc()
      off5At[p] = (off5At[p] or 0) + 1
      if #firstVals < 24 then
        firstVals[#firstVals + 1] = string.format("%02X@%08X", data & 0xFF, p)
      end
    end
    return data
  end)
end)
print("[p50] sysreg tap ok=" .. tostring(tapOk))

-- 2. the small-data area -------------------------------------------------------------------
local function dumpSda(tag)
  local r2 = state("R2")
  if not r2 then
    print("[p50] " .. tag .. ": no R2 in CPU state")
    return
  end
  local g = rd32(r2 + 4)
  local pIdx = rd32(r2 + 2912)
  local pTbl = rd32(r2 + 2916)
  print(string.format("[p50] %s f=%d R2=%08X [r2+4]=%s [r2+2912]=%s [r2+2916]=%s",
    tag, frames, r2,
    g and string.format("%08X", g) or "?",
    pIdx and string.format("%08X", pIdx) or "?",
    pTbl and string.format("%08X", pTbl) or "?"))

  if pIdx then
    local cur = rd32(pIdx)
    print(string.format("[p50]   level word at %08X = %s", pIdx, cur and tostring(cur) or "?"))
  end
  if g then
    local head, tail = rd32(g + 256), rd32(g + 260)
    print(string.format("[p50]   global+19=%s +106=%s head=%s tail=%s",
      tostring(rd8(g + 19)), tostring(rd8(g + 106)),
      head and tostring(head) or "?", tail and tostring(tail) or "?"))
  end
  if pTbl then
    local parts = {}
    for i = 0, 79 do
      local v = rd8(pTbl + i)
      parts[#parts + 1] = v and string.format("%d", v) or "?"
    end
    print("[p50]   table[" .. string.format("%08X", pTbl) .. "..]: " .. table.concat(parts, ","))
  end
end

-- 3. reporting -----------------------------------------------------------------------------
local function report(tag)
  local parts, total = {}, 0
  for o = 0, 7 do
    parts[#parts + 1] = string.format("%d:%d", o, counts[o] or 0)
    total = total + (counts[o] or 0)
  end
  local perPc = {}
  for p, n in pairs(off5At) do perPc[#perPc + 1] = string.format("%08X x%d", p, n) end
  table.sort(perPc)
  print(string.format("[p50] %s f=%d pc=%08X sysreg writes total=%d  offs5=%d  [%s]",
    tag, frames, pc(), total, counts[5] or 0, table.concat(parts, " ")))
  print("[p50]   offset5 by PC: " .. (table.concat(perPc, "  ")))
end

local function tick()
  frames = frames + 1
  for _, f in ipairs({ 300, 700, 1500 }) do
    if frames == f and not dumpedAt[f] then
      dumpedAt[f] = true
      dumpSda("sda@" .. f)
    end
  end
  if frames % 600 == 0 then report("mark") end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p50") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p50") end) end
print("[p50] hook ok=" .. tostring(hooked))

pcall(function()
  emu.register_stop(function()
    report("stop")
    dumpSda("sda@stop")
    print("[p50] first offset-5 values: " .. table.concat(firstVals, " "))
  end)
end)
