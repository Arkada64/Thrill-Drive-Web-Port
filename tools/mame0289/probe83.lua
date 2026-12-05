-- probe83.lua: every write and read the init call at 0x80002268 (0x8000D2DC) makes.
-- Frames 400..700, write taps on the sysreg, the GN676 LAN windows and the pool it clears, filtered
-- to the PCs of the call (0x8000D0E0..0x8000D36C) so later code cannot blur the picture.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function hex(v) return string.format("%08X", v & 0xFFFFFFFF) end

local POOL  = 0x80251BAC
local POOLN = 0x1C34
local P68   = 0x802537E4
local CALL_LO, CALL_HI = 0x8000D0E0, 0x8000D36C

local poolHdr, poolBulk, poolMark = {}, { n = 0, lo = nil, hi = nil }, {}
local sysw, lanw, lanr = {}, {}, {}
local order = {}

local function pc() return cpu.state["PC"].value end

local function record(tbl, p, a, d)
  local key = hex(p) .. ":" .. hex(a)
  if not tbl[key] then
    tbl[key] = { pc = p, a = a, n = 0, d = d }
    order[#order + 1] = key
  end
  tbl[key].n = tbl[key].n + 1
  tbl[key].d = d
end

local function onWrite(off, data, mask)
  local p = pc()
  if p < CALL_LO or p >= CALL_HI then return end
  local a = off & 0xFFFFFFFF
  if a >= 0x7D010000 and a <= 0x7D01FFFF then record(sysw, p, a, data); return end
  if a >= 0x7D040000 and a <= 0x7D05FFFF then record(lanw, p, a, data); return end
  if a >= POOL and a < POOL + POOLN then
    if a < POOL + 0x20 then record(poolHdr, p, a, data)
    else
      poolBulk.n = poolBulk.n + 1
      poolBulk.lo = (poolBulk.lo == nil or a < poolBulk.lo) and a or poolBulk.lo
      poolBulk.hi = (poolBulk.hi == nil or a > poolBulk.hi) and a or poolBulk.hi
    end
    return
  end
  if a >= P68 - 4 and a < P68 + 0x7F0 then record(poolMark, p, a, data) end
end

local function onRead(off, data, mask)
  local p = pc()
  if p < CALL_LO or p >= CALL_HI then return end
  local a = off & 0xFFFFFFFF
  if a >= 0x7D040000 and a <= 0x7D05FFFF then record(lanr, p, a, data) end
end

print("w tap: " .. tostring(pcall(function() sp:install_write_tap(0x7D010000, 0x7D01FFFF, "s", onWrite) end)))
pcall(function() sp:install_write_tap(0x7D040000, 0x7D05FFFF, "l", onWrite) end)
pcall(function() sp:install_write_tap(POOL, P68 + 0x7EC, "r", onWrite) end)
pcall(function() sp:install_read_tap(0x7D040000, 0x7D05FFFF, "lr", onRead) end)

local frames = 0
local function tick()
  frames = frames + 1
  if frames ~= 700 then return end
  print(string.format("[p83] pool=%08X len=%X p68=%08X", POOL, POOLN, P68))
  print(string.format("[p83] bulk writes n=%d lo=%s hi=%s", poolBulk.n,
    poolBulk.lo and hex(poolBulk.lo) or "-", poolBulk.hi and hex(poolBulk.hi) or "-"))
  local function dump(name, tbl)
    local keys = {}
    for k in pairs(tbl) do keys[#keys + 1] = k end
    table.sort(keys)
    for _, k in ipairs(keys) do
      local e = tbl[k]
      print(string.format("[p83] %s pc=%s at=%s val=%02X n=%d", name, hex(e.pc), hex(e.a), e.d & 0xFF, e.n))
    end
    if #keys == 0 then print("[p83] " .. name .. " none") end
  end
  dump("hdr", poolHdr)
  dump("mark", poolMark)
  dump("sysw", sysw)
  dump("lanw", lanw)
  dump("lanr", lanr)
end
emu.register_frame_done(tick, "p83")
