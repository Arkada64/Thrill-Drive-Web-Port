-- probe31.lua: drive the coin input and see whether the game ever sends the CG board work.
--
-- probe28/probe29/30 showed the CG side boots and then receives nothing: 0 shared-RAM reads,
-- 0 shared-RAM writes, 0 comm reads over 200 frames, while the PowerPC takes interrupts and runs
-- code. Two candidate explanations, and this probe separates them:
--
--   (a) the game is waiting for credit/attract state (no coin), so the scene code never starts;
--   (b) the scene code does run but the display-list producer is somewhere not yet reached.
--
-- Method: hold Coin 1 for a short window twice, and watch the CG window with write taps that
-- print FULL 32-bit values and masks. probe28 printed `data & 0xFF`, which would have hidden
-- bit 28 (DSP reset) and bit 24 (bank) on a word-wide write - the very bits that matter here.
-- It also counts K001604 register and palette writes, since a 2D attract screen would show up
-- there even if no display list is produced.
--
-- Runs under: mame -autoboot_script probe31.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 60

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local sharedWrites, sharedReads, commWrites, commReads = 0, 0, 0, 0
local regWrites, palWrites, tileWrites = 0, 0, 0
local firstShared, commLog, regLog = {}, {}, {}

local function hex(v, w) return string.format("%0" .. (w or 8) .. "X", v or 0) end

-- --- find the input port ----------------------------------------------------------------
local in2 = nil
local portTags = {}
for tag, port in pairs(mame.ioport.ports) do
  portTags[#portTags + 1] = tag
  if tag == ":IN2" then in2 = port end
end
table.sort(portTags)
print("[p31] ports: " .. table.concat(portTags, " "))

if in2 then
  local parts = {}
  for i, field in ipairs(in2.fields) do
    local ok, nm = pcall(function() return field.name end)
    local ok2, mk = pcall(function() return field.mask end)
    parts[#parts + 1] = string.format("%s/%s", tostring(ok and nm or "?"), hex(ok2 and mk or 0))
  end
  print("[p31] IN2 fields: " .. table.concat(parts, " "))
end

local function portRead()
  if not in2 then return nil end
  local ok, v = pcall(function() return in2:read() end)
  if ok then return v end
  return nil
end

-- Two ways to drive it; whichever works is reported, and the read-back proves it.
local writeMode = "none"
local function portWrite(value)
  if not in2 then return false end
  local ok = pcall(function() in2:write(value) end)
  if ok then writeMode = "port:write"; return true end
  local ok2 = pcall(function()
    for _, field in ipairs(in2.fields) do field.value = value end
  end)
  if ok2 then writeMode = "field.value"; return true end
  return false
end

-- --- taps ------------------------------------------------------------------------------
pcall(function()
  sp:install_write_tap(0x78000000, 0x7800FFFF, "p31shw", function(off, data, mask)
    sharedWrites = sharedWrites + 1
    if #firstShared < 8 then
      firstShared[#firstShared + 1] = string.format("%06X<-%08X&%08X", off & 0xFFFF, data, mask)
    end
    return data
  end)
  sp:install_read_tap(0x78000000, 0x7800FFFF, "p31shr", function(off, data, mask)
    sharedReads = sharedReads + 1
    return data
  end)
  sp:install_write_tap(0x780C0000, 0x780C0003, "p31cmw", function(off, data, mask)
    commWrites = commWrites + 1
    if #commLog < 12 then
      commLog[#commLog + 1] = string.format("%X<-%08X&%08X", off & 3, data, mask)
    end
    return data
  end)
  sp:install_read_tap(0x780C0000, 0x780C0003, "p31cmr", function(off, data, mask)
    commReads = commReads + 1
    if #commLog < 12 then commLog[#commLog + 1] = string.format("read %X -> %08X", off & 3, data) end
    return data
  end)
  sp:install_write_tap(0x74000000, 0x740000FF, "p31reg", function(off, data, mask)
    regWrites = regWrites + 1
    if #regLog < 8 then regLog[#regLog + 1] = string.format("%02X<-%04X", off & 0xFF, data & 0xFFFF) end
    return data
  end)
  sp:install_write_tap(0x74010000, 0x7401FFFF, "p31pal", function(off, data, mask)
    palWrites = palWrites + 1
    return data
  end)
  sp:install_write_tap(0x74020000, 0x7403FFFF, "p31til", function(off, data, mask)
    tileWrites = tileWrites + 1
    return data
  end)
end)

local function report(tag)
  print(string.format(
    "[p31] %s f=%d shared r/w=%d/%d comm r/w=%d/%d k001604 reg/pal/tile=%d/%d/%d in2=%s mode=%s",
    tag, frames, sharedReads, sharedWrites, commReads, commWrites,
    regWrites, palWrites, tileWrites, hex(portRead(), 2), writeMode))
end

-- Coin 1 is IN2 bit 7, active low (hornet's INPUT_PORTS: 0x80 = IPT_COIN1).
local PRESS = 0x7f    -- bit 7 clear = coin pressed, everything else released
local RELEASE = 0xff

local function tick()
  frames = frames + 1

  if frames >= 900 and frames < 960 then portWrite(PRESS)
  elseif frames >= 2400 and frames < 2460 then portWrite(PRESS)
  elseif frames >= 960 and frames < 1000 then portWrite(RELEASE)
  elseif frames >= 2460 and frames < 2500 then portWrite(RELEASE) end

  if frames == 300 or frames == 600 or frames == 899 or frames == 1200 or frames == 2399
     or frames == 2600 or frames == 3000 or frames == 3600 then
    report("mark")
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p31") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p31") end) end
print("[p31] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    report("stop")
    if #firstShared > 0 then print("[p31] shared writes: " .. table.concat(firstShared, "  ")) end
    if #commLog > 0 then print("[p31] comm: " .. table.concat(commLog, "  ")) end
    if #regLog > 0 then print("[p31] k001604 regs: " .. table.concat(regLog, "  ")) end
  end)
end)
