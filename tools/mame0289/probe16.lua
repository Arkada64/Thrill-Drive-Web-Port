-- probe16.lua: find the caller that spins in udelay(), and what it polls.
--
-- FUN_8000a9d4 is udelay(us): r31 = us << 5 (32 MHz ticks), r27 = -mftblo(), and it kicks
-- the watchdog (0x7d010006, sysreg offset 6, bit 7 = WDTCLK) inside the wait.  PC samples
-- land inside it because that is where all the time goes, so the address alone says nothing
-- about the stall.  Its epilogue reloads LR from 0x58(r1), so the caller is readable.
--
-- env P16_TAG=<text>  P16_EVERY=<frames between samples, default 60>
local mame = manager.machine
local TAG = os.getenv("P16_TAG") or "run"
local EVERY = tonumber(os.getenv("P16_EVERY") or "60")

local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local frames = 0

local rcnt = {}
local wcnt = {}

local function msg(s) print("[" .. TAG .. "] " .. tostring(s)) end

local function key(off, mask)
  return string.format("%03X/%s", off % 0x100000, mask == 0xFFFF0000 and "HI" or "LO")
end

local function bump(t, off, mask)
  local k = key(off, mask)
  t[k] = (t[k] or 0) + 1
end

local function tap(desc, lo, hi, writer)
  local ok, err = pcall(function()
    if writer then
      sp:install_write_tap(lo, hi, desc, function(off, data, mask) bump(wcnt, off, mask) end)
    else
      sp:install_read_tap(lo, hi, desc, function(off, data, mask)
        bump(rcnt, off, mask)
        return data
      end)
    end
  end)
  msg(("tap %s %08X-%08X ok=%s %s"):format(desc, lo, hi, tostring(ok), tostring(err or "")))
end

tap("sysr", 0x7D000000, 0x7D00FFFF, false)   -- sysreg read block (IN0..eeprom/adc)
tap("comm", 0x780C0000, 0x780C0003, false)   -- CG dsp comm
tap("shar", 0x78000000, 0x7800FFFF, false)   -- CG shared RAM window
tap("sysw", 0x7D010000, 0x7D01FFFF, true)    -- sysreg write block (watchdog at +6)

-- register names differ per core; probe and report which ones resolve
local function reg(names)
  for _, n in ipairs(names) do
    local ok, v = pcall(function() return cpu.state[n].value end)
    if ok and v ~= nil then return v, n end
  end
  return nil, "?"
end

local function dump()
  local pc = reg({ "PC" })
  local r1, n1 = reg({ "R1", "GPR1", "r1", "SP" })
  local lr = reg({ "LR" })
  local saved = nil
  if r1 then
    local ok, v = pcall(function() return sp:read_u32(r1 + 0x58) end)
    if ok then saved = v end
  end
  msg(string.format("f=%d pc=%08X r1=%s lr=%08X savedLR@r1+58=%s",
    frames, pc or 0, r1 and string.format("%08X(%s)", r1, n1) or "-",
    lr or 0, saved and string.format("%08X", saved) or "-"))
end

local function report()
  local function line(t, hdr)
    local keys = {}
    for k in pairs(t) do keys[#keys + 1] = k end
    table.sort(keys)
    local out = {}
    for _, k in ipairs(keys) do out[#out + 1] = string.format("%s=%d", k, t[k]) end
    msg(hdr .. " " .. table.concat(out, " "))
  end
  line(rcnt, "reads:")
  line(wcnt, "writes:")
end

local function on_frame()
  frames = frames + 1
  if frames % EVERY == 0 then dump() end
  if frames == 300 or frames == 900 or frames == 1500 then report() end
end

reg({ "R1", "GPR1", "r1", "SP" })  -- warm the name probe so its result is visible in the log
local fok = pcall(function() emu.register_frame_done(on_frame, "p16") end)
if not fok then fok = pcall(function() emu.register_frame(on_frame, "p16") end) end
msg("frame hook ok=" .. tostring(fok) .. " every=" .. EVERY)
