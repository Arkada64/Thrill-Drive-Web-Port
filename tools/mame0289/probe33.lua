-- probe33.lua: drive Coin 1 / Start 1 / Service Mode onto the bus and watch for CG work.
--
-- Why the input has to be forced on the bus rather than written to the ioport: MAME recomputes
-- every port from the natural input state at the start of each frame, and probe32 shows it -
-- `:IN2`'s `write(0x7F)` succeeds but an immediate `read()` still returns 0xFF, and every mark
-- kept reporting 0xFF. probe27's read-tap override is the mechanism that actually reaches the
-- software.
--
-- The addresses come from hornet.cpp rather than from guessing: the driver maps
-- 0x7D000000-0x7D00FFFF to `sysreg_r(offset)`, which is a byte-wide handler, and it dispatches
--
--   case 0 -> m_in[0]->read()      I/O port 0, at 0x7D000000
--   case 1 -> m_in[1]->read()      I/O port 1, at 0x7D000001
--   case 2 -> m_in[2]->read()      I/O port 2, at 0x7D000002   <-- Coin 1 / Service
--   case 3 -> status byte (JVS sense, EEPROM DO, ADC)          at 0x7D000003
--   case 4 -> m_dsw->read()        DIP switches, at 0x7D000004
--
-- probe32's read log agrees: the software reads +01 (IN1) and +04 (DSW=0x3F) but never +02 in
-- the first 20 s, which is consistent with "still in the boot's post-init idle, has not looked
-- at the coin line yet".
--
-- thrilld_gp's IN2 (base `thrilld` plus its own IN0 modification):
--   0x80 COIN1, 0x40 COIN2, 0x20 SERVICE1, 0x10 SERVICE mode, 0x08 SERVICE2, rest unused.
-- thrilld_gp's IN0 (from the port listing): 0x80 1 Player Start, 0x40 Shift Up, 0x20 Shift Down.
--
-- Sequence: coin at 20 s, Start 1 shortly after (a credited game needs a start press), a second
-- start press in case the first opened something, then Service Mode at 40 s to see whether the
-- test menu reaches the CG board. 120 s total, which is long enough for attract mode to cycle.
--
-- Runs under: mame -autoboot_script probe33.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 120

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local sharedReads, sharedWrites, commReads, commWrites = 0, 0, 0, 0
local regWrites, palWrites, tileWrites = 0, 0, 0
local firstShared, commLog = {}, {}
local readCount, forcedCount = {}, {}
local sawIn2 = {}

local function hex(v, w) return string.format("%0" .. (w or 8) .. "X", (v or 0) & 0xFFFFFFFF) end

-- --- forcing helpers --------------------------------------------------------------------
-- The tap gets a byte lane (mask) of a 32-bit read. Pull the byte out arithmetically, edit it,
-- put it back, so no Lua bitwise operators are needed whatever Lua version MAME embeds.
local function laneShift(mask)
  if mask == 0xFF000000 then return 24 end
  if mask == 0x00FF0000 then return 16 end
  if mask == 0x0000FF00 then return 8 end
  if mask == 0x000000FF then return 0 end
  return nil
end

local function clearBits(byte, clear)
  local r = 0
  for i = 0, 7 do
    local bv = 2 ^ i
    local has = byte % (2 * bv) >= bv
    local drop = clear % (2 * bv) >= bv
    if has and not drop then r = r + bv end
  end
  return r
end

-- windows: [address] = { {from, to, bits} }
local windows = {
  [0x7D000002] = {
    { 1200, 1260, 0x80 },   -- Coin 1
    { 2400, 2460, 0x10 },   -- Service Mode (test menu)
  },
  [0x7D000000] = {
    { 1300, 1340, 0x80 },   -- 1 Player Start
    { 1500, 1540, 0x80 },   -- 1 Player Start again
  },
}

local function bitsFor(addr)
  local set = windows[addr]
  if not set then return 0 end
  local bits = 0
  for _, w in ipairs(set) do
    if frames >= w[1] and frames < w[2] then bits = bits + w[3] end
  end
  return bits
end

pcall(function()
  sp:install_read_tap(0x7D000000, 0x7D0000FF, "p33in", function(off, data, mask)
    local addr = 0x7D000000 + (off & 0xFF)
    readCount[off & 0xFF] = (readCount[off & 0xFF] or 0) + 1
    local clear = bitsFor(addr)
    local sh = laneShift(mask)
    if clear == 0 or not sh then return data end
    local unit = 2 ^ sh
    local byte = math.floor(data / unit) % 256
    local newByte = clearBits(byte, clear)
    forcedCount[off & 0xFF] = (forcedCount[off & 0xFF] or 0) + 1
    if not sawIn2[off & 0xFF] then
      sawIn2[off & 0xFF] = true
      print(string.format("[p33] f=%d forcing +%02X byte %02X -> %02X (clear %02X)",
        frames, off & 0xFF, byte, newByte, clear))
    end
    return data - byte * unit + newByte * unit
  end)
end)

-- --- CG traffic -------------------------------------------------------------------------
pcall(function()
  sp:install_write_tap(0x78000000, 0x7800FFFF, "p33shw", function(off, data, mask)
    sharedWrites = sharedWrites + 1
    if #firstShared < 10 then
      firstShared[#firstShared + 1] = string.format("f%d %06X<-%08X&%08X", frames, off & 0xFFFF, data, mask)
    end
    return data
  end)
  sp:install_read_tap(0x78000000, 0x7800FFFF, "p33shr", function(off, data, mask)
    sharedReads = sharedReads + 1
    return data
  end)
  sp:install_write_tap(0x780C0000, 0x780C0003, "p33cmw", function(off, data, mask)
    commWrites = commWrites + 1
    if #commLog < 14 then commLog[#commLog + 1] = string.format("f%d %X<-%08X&%08X", frames, off & 3, data, mask) end
    return data
  end)
  sp:install_read_tap(0x780C0000, 0x780C0003, "p33cmr", function(off, data, mask)
    commReads = commReads + 1
    if #commLog < 14 then commLog[#commLog + 1] = string.format("f%d read %X -> %08X", frames, off & 3, data) end
    return data
  end)
  sp:install_write_tap(0x74000000, 0x740000FF, "p33reg", function(off, data, mask)
    regWrites = regWrites + 1
    return data
  end)
  sp:install_write_tap(0x74010000, 0x7401FFFF, "p33pal", function(off, data, mask)
    palWrites = palWrites + 1
    return data
  end)
  sp:install_write_tap(0x74020000, 0x7403FFFF, "p33til", function(off, data, mask)
    tileWrites = tileWrites + 1
    return data
  end)
end)

local function report(tag)
  local rc, fc = {}, {}
  for k, n in pairs(readCount) do rc[#rc + 1] = string.format("%02X x%d", k, n) end
  for k, n in pairs(forcedCount) do fc[#fc + 1] = string.format("%02X x%d", k, n) end
  table.sort(rc); table.sort(fc)
  print(string.format(
    "[p33] %s f=%d shared r/w=%d/%d comm r/w=%d/%d k001604 reg/pal/tile=%d/%d/%d",
    tag, frames, sharedReads, sharedWrites, commReads, commWrites, regWrites, palWrites, tileWrites))
  print(string.format("[p33] %s reads[%s] forced[%s]", tag, table.concat(rc, " "), table.concat(fc, " ")))
end

local function tick()
  frames = frames + 1
  if frames == 1199 or frames == 1400 or frames == 1600 or frames == 2000 or frames == 2399
     or frames == 2700 or frames == 3600 or frames == 4800 or frames == 6000 then
    report("mark")
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p33") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p33") end) end
print("[p33] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    report("stop")
    if #firstShared > 0 then print("[p33] shared writes: " .. table.concat(firstShared, "  ")) end
    if #commLog > 0 then print("[p33] comm: " .. table.concat(commLog, "  ")) end
  end)
end)
