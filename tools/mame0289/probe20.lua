-- probe20.lua: with the 0x7d000002 busy bit cleared, is the CG board ever touched?
--
-- probe19 showed the boot leaves the udelay spin once sysreg offset 2 reads 0, then settles
-- in the post-init loop at 0x800022b0 (bl 0x8008a71c).  This run keeps that override in place
-- and counts every access to the CG windows and the 2D chip, so the port knows what actually
-- needs a device behind it.
--
-- env P20_TAG=<text>
local mame = manager.machine
local TAG = os.getenv("P20_TAG") or "run"
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local frames = 0
local forced = 0
local rr, rw = {}, {}

local function msg(s) print("[" .. TAG .. "] " .. tostring(s)) end
local function key(off, mask) return string.format("%06X:%08X", off % 0x1000000, mask) end

local ok, err = pcall(function()
  sp:install_read_tap(0x7D000000, 0x7D00FFFF, "p20adc", function(off, data, mask)
    if (off % 0x100) == 0x00 and mask == 0x0000FF00 then
      forced = forced + 1
      return data & ~mask
    end
    return data
  end)
end)
msg("adc tap ok=" .. tostring(ok) .. " " .. tostring(err or ""))

local function taps(desc, lo, hi)
  local okr = pcall(function()
    sp:install_read_tap(lo, hi, "p20r" .. desc, function(off, data, mask)
      local k = desc .. " " .. key(off, mask)
      rr[k] = (rr[k] or 0) + 1
      return data
    end)
  end)
  local okw = pcall(function()
    sp:install_write_tap(lo, hi, "p20w" .. desc, function(off, data, mask)
      local k = desc .. " " .. key(off, mask)
      rw[k] = (rw[k] or 0) + 1
    end)
  end)
  msg(("taps %s %06X-%06X r=%s w=%s"):format(desc, lo, hi, tostring(okr), tostring(okw)))
end

taps("shar", 0x78000000, 0x7800FFFF)   -- CG shared RAM
taps("comm", 0x780C0000, 0x780C0003)   -- CG dsp comm
taps("k604", 0x74000000, 0x740000FF)   -- 2D chip registers

local function reg(n)
  local o, v = pcall(function() return cpu.state[n].value end)
  if o then return v end
  return nil
end

local function timeline(t, hdr)
  local ks = {}
  for k in pairs(t) do ks[#ks + 1] = k end
  table.sort(ks)
  local out = {}
  for _, k in ipairs(ks) do out[#out + 1] = string.format("%s=%d", k, t[k]) end
  msg(hdr .. (out[1] and (" " .. table.concat(out, " ")) or " none"))
end

local function on_frame()
  frames = frames + 1
  if frames % 300 == 0 then
    msg(string.format("f=%d pc=%08X forced=%d", frames, reg("PC") or 0, forced))
  end
  if frames % 1200 == 0 then
    timeline(rr, "reads:")
    timeline(rw, "writes:")
  end
end

local fok = pcall(function() emu.register_frame_done(on_frame, "p20") end)
if not fok then fok = pcall(function() emu.register_frame(on_frame, "p20") end) end
msg("hook ok=" .. tostring(fok))
