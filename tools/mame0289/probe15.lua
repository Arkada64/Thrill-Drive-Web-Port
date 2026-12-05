-- probe15.lua: definitive dynamic read/write census of the K001604 register block.
--
-- MAME reports tap offsets word-aligned and marks the touched half in `mask`:
--   mask 0xFFFF0000 -> the high half of the word (offsets 0x00,0x04,...,0x14,0x30)
--   mask 0x0000FFFF -> the low  half of the word (offsets 0x02,0x06,...,0x16,0x32)
-- so a `lhz` of register 0x16 is reported as +0x14 with mask 0x0000FFFF.  Counts are kept
-- per (offset, half) so 0x16 vs 0x14 and 0x32 vs 0x30 never get conflated.
--
-- The game's own boot does not reach the status poll (it stalls in a udelay loop waiting on
-- sysreg 2 bit 0; see ../ghidra/boot-handshake.md), so with
-- P15_HIJACK=1 the CPU is redirected into FUN_000540E4 with LR pointing back at itself, using
-- the game's live stack: the real poll code then runs.  P15_FORCE=1 answers it with 0x3F7,
-- the value the port must return.
--
-- env P15_HIJACK=0|1 default 1  env P15_FORCE=0|1 default 1
-- env P15_AT=<frame> default 200   env P15_TAG=<text>
local mame = manager.machine
local TAG = os.getenv("P15_TAG") or "run"
local HIJACK = (os.getenv("P15_HIJACK") or "1") ~= "0"
local FORCE = (os.getenv("P15_FORCE") or "1") ~= "0"
local AT = tonumber(os.getenv("P15_AT") or "200")
local REG = 0x74000000
local POLL = 0x800540E4

local cnt = {}     -- key "off:hi" -> {r=, w=}
local frames = 0
local hijacked = false
local forced = 0

local function msg(s) print("[" .. TAG .. "] " .. tostring(s)) end

local function pcval()
  local ok, v = pcall(function() return mame.devices[":maincpu"].state["PC"].value end)
  if ok then return v end
  return 0
end

local function key(off, mask)
  return string.format("%03X:%s", off % 0x100, mask == 0xFFFF0000 and "HI" or "LO")
end

local function bump(off, mask, w)
  local k = key(off, mask)
  local e = cnt[k]
  if not e then
    e = { r = 0, w = 0 }
    cnt[k] = e
  end
  if w then e.w = e.w + 1 else e.r = e.r + 1 end
end

local sp = mame.devices[":maincpu"].spaces["program"]

local ok, err = pcall(function()
  sp:install_read_tap(REG, REG + 0xFF, "p15r", function(off, data, mask)
    bump(off, mask, false)
    if FORCE and mask == 0x0000FFFF and (off % 0x100) == 0x14 then
      forced = forced + 1
      return 0x3F7            -- the low half of word 0x14 is register 0x16
    end
    return data
  end)
end)
msg("reg read tap ok=" .. tostring(ok) .. " " .. tostring(err))

ok, err = pcall(function()
  sp:install_write_tap(REG, REG + 0xFF, "p15w", function(off, data, mask)
    bump(off, mask, true)
  end)
end)
msg("reg write tap ok=" .. tostring(ok) .. " " .. tostring(err))

local function report()
  msg(string.format("--- frame %d hijack=%s force=%s forced=%d pc=%08X ---", frames,
    tostring(hijacked), tostring(FORCE), forced, pcval()))
  local keys = {}
  for k in pairs(cnt) do keys[#keys + 1] = k end
  table.sort(keys)
  for _, k in ipairs(keys) do
    local e = cnt[k]
    msg(string.format("%s reads=%d writes=%d", k, e.r, e.w))
  end
end

local function on_frame()
  frames = frames + 1
  if frames == AT then
    if HIJACK then
      local cpu = mame.devices[":maincpu"]
      pcall(function() cpu.state["PC"].value = POLL end)
      pcall(function() cpu.state["LR"].value = POLL end)
      hijacked = true
      msg("hijacked into poll, pc=" .. string.format("%08X", pcval()))
    end
  elseif frames == 400 or frames == 900 then
    report()
  end
end

local fok = pcall(function() emu.register_frame_done(on_frame, "p15") end)
if not fok then
  fok = pcall(function() emu.register_frame(on_frame, "p15") end)
end
msg("frame hook ok=" .. tostring(fok) .. " hijack=" .. tostring(HIJACK) .. " at " .. AT)
