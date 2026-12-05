-- probe51.lua: which sysreg offsets does the boot actually write, and from where?
--
-- probe50 tapped 0x7D010000-0x7D010007 and saw 149 writes to offset 0, 396154 to offset 4, and
-- *none* to offset 5 - yet the routine it was watching (0x8008A78C) demonstrably ran, because the
-- level word at [r2+2912] came out as 20 and the queue head/tail were reset. So either the pulse
-- primitives write an offset other than 5, or the tap range missed them. Hand-subtracting the
-- displacement (`stb r30,[r31-12139]` with r31 = 0x7D012F70) is exactly the kind of arithmetic
-- that should not be load-bearing, so this probe measures the whole window instead:
--
--   1. Every write to 0x7D010000-0x7D01FFFF, keyed by *absolute address*, with the PCs that
--      wrote it. That names the ramp's address directly and separates it from the per-pass writes.
--   2. The same 396k-write stream at offset 4: which PC produces it. If it is `udelay`, then the
--      port's "udelay feeds the watchdog at +6" comment is wrong and needs fixing.
--   3. The SDA level word and the table, again, to confirm the ramp's step count = table delta.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 90
--                                        -autoboot_script probe51.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local byAddr = {}     -- "7D01xxxx" -> { count = n, pcs = { [pc] = n } }
local dumpedAt = {}
local firstWrites = {} -- raw (address, value, pc) triples, to check the tap's own convention

local function state(name)
  local ok, entry = pcall(function() return cpu.state[name] end)
  if not ok or entry == nil then return nil end
  local ok2, v = pcall(function() return entry.value end)
  if ok2 and type(v) == "number" then return v end
  return nil
end

local function pc() return state("PC") or 0xFFFFFFFF end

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

local tapOk = pcall(function()
  sp:install_write_tap(0x7D010000, 0x7D01FFFF, "p51sys", function(off, data, mask)
    local a = string.format("%08X", 0x7D010000 + off)
    local e = byAddr[a]
    if not e then
      e = { count = 0, pcs = {} }
      byAddr[a] = e
    end
    e.count = e.count + 1
    local p = string.format("%08X", pc())
    e.pcs[p] = (e.pcs[p] or 0) + 1
    if #firstWrites < 48 then
      firstWrites[#firstWrites + 1] = string.format("%08X<-%02X@%s", 0x7D010000 + off, data & 0xFF, p)
    end
    return data
  end)
end)
print("[p51] whole-window tap ok=" .. tostring(tapOk))

local function dumpSda(tag)
  local r2 = state("R2")
  if not r2 then
    print("[p51] " .. tag .. ": no R2")
    return
  end
  local g = rd32(r2 + 4)
  local pIdx = rd32(r2 + 2912)
  local pTbl = rd32(r2 + 2916)
  local cur = pIdx and rd32(pIdx)
  print(string.format("[p51] %s f=%d R2=%08X global=%s level=%s table=%s levelNow=%s g+106=%s",
    tag, frames, r2,
    g and string.format("%08X", g) or "?",
    pIdx and string.format("%08X", pIdx) or "?",
    pTbl and string.format("%08X", pTbl) or "?",
    cur and tostring(cur) or "?",
    g and tostring(rd8(g + 106)) or "?"))
end

local function report(tag)
  local keys = {}
  for k in pairs(byAddr) do keys[#keys + 1] = k end
  table.sort(keys, function(a, b) return byAddr[a].count > byAddr[b].count end)
  print(string.format("[p51] %s f=%d distinct addresses=%d", tag, frames, #keys))
  for i = 1, math.min(#keys, 10) do
    local k = keys[i]
    local pcs = {}
    for p, n in pairs(byAddr[k].pcs) do pcs[#pcs + 1] = string.format("%s x%d", p, n) end
    table.sort(pcs)
    print(string.format("[p51]   %s x%d  from %s", k, byAddr[k].count, table.concat(pcs, " ")))
  end
end

local function tick()
  frames = frames + 1
  for _, f in ipairs({ 300, 700, 1500 }) do
    if frames == f and not dumpedAt[f] then
      dumpedAt[f] = true
      dumpSda("sda@" .. f)
    end
  end
  if frames == 60 and #firstWrites > 0 and not dumpedAt.raw then
    dumpedAt.raw = true
    print("[p51] first writes: " .. table.concat(firstWrites, " "))
  end
  if frames % 900 == 0 then report("mark") end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p51") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p51") end) end
print("[p51] hook ok=" .. tostring(hooked))

pcall(function()
  emu.register_stop(function()
    report("stop")
    dumpSda("sda@stop")
    print("[p51] first writes: " .. table.concat(firstWrites, " "))
  end)
end)
