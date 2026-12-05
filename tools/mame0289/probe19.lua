-- probe19.lua: clear the ADC status bit at 0x7d000002 and watch the boot proceed.
--
-- caller r29 = 0x7d002f80, so the loop at 0x800a7130/0x800a7148 polls 0x7d000002 (sysreg
-- offset 2 = ADC12138).  MAME returns 0xff there, the low nibble is polled and bit 0 stays
-- set, so the wait never ends and the watchdog is kicked forever inside udelay(16000).
--
-- This overrides that one lane with 0 and samples PC + a few progress flags each second.
--
-- env P19_TAG=<text>  P19_FORCE=0|1 (default 1)
local mame = manager.machine
local TAG = os.getenv("P19_TAG") or "run"
local FORCE = (os.getenv("P19_FORCE") or "1") ~= "0"

local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local frames = 0
local forced = 0
local seen = {}

local function msg(s) print("[" .. TAG .. "] " .. tostring(s)) end
local function key(off, mask) return string.format("%03X:%08X", off % 0x100, mask) end

local ok, err = pcall(function()
  sp:install_read_tap(0x7D000000, 0x7D0000FF, "p19", function(off, data, mask)
    local k = key(off, mask)
    seen[k] = (seen[k] or 0) + 1
    -- MAME lane masks for a 32-bit word: byte+0=FF000000, +1=00FF0000,
    -- +2=0000FF00, +3=000000FF.  The poll is byte 0x7d000002, so lane +2.
    if FORCE and (off % 0x100) == 0x00 and mask == 0x0000FF00 then
      forced = forced + 1
      return data & ~mask          -- the byte at 0x7d000002 reads 0
    end
    return data
  end)
end)
msg("tap ok=" .. tostring(ok) .. " " .. tostring(err or ""))

local function reg(n)
  local o, v = pcall(function() return cpu.state[n].value end)
  if o then return v end
  return nil
end

local function u8(a)
  local o, v = pcall(function() return sp:read_u8(a) end)
  if o then return v end
  return nil
end

local function on_frame()
  frames = frames + 1
  if frames % 120 == 0 then
    local pc = reg("PC") or 0
    msg(string.format("f=%d pc=%08X forced=%d reads=%d adc=%02X", frames, pc, forced,
      seen["000:0000FF00"] or 0, u8(0x7D000002) or 0))
  end
  if frames % 600 == 0 then
    local ks = {}
    for k in pairs(seen) do ks[#ks + 1] = k end
    table.sort(ks)
    local out = {}
    for _, k in ipairs(ks) do out[#out + 1] = k .. "=" .. seen[k] end
    msg("reads " .. table.concat(out, " "))
  end
end

local fok = pcall(function() emu.register_frame_done(on_frame, "p19") end)
if not fok then fok = pcall(function() emu.register_frame(on_frame, "p19") end) end
msg("hook ok=" .. tostring(fok) .. " force=" .. tostring(FORCE))
