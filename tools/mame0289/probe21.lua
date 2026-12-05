-- probe21.lua: what the PPC actually says to the CG board once boot proceeds.
--
-- With sysreg offset 2 bit 0 cleared (probe19), the boot reaches the main queue loop and the
-- CG windows are never read.  This logs every write to 0x780c0000-0x780c0003 with its value and
-- the PC that issued it, so the port knows the exact CG contract at boot time.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local frames = 0
local forced = 0
local lines = {}

local function msg(s) print("[p21] " .. tostring(s)) end

local function reg(n)
  local o, v = pcall(function() return cpu.state[n].value end)
  if o then return v end
  return nil
end

local ok, err = pcall(function()
  sp:install_read_tap(0x7D000000, 0x7D00FFFF, "p21adc", function(off, data, mask)
    if (off % 0x100) == 0x00 and mask == 0x0000FF00 then
      forced = forced + 1
      return data & ~mask
    end
    return data
  end)
end)
msg("adc tap ok=" .. tostring(ok) .. " " .. tostring(err or ""))

local okw, errw = pcall(function()
  sp:install_write_tap(0x780C0000, 0x780C0003, "p21comm", function(off, data, mask)
    if #lines < 40 then
      lines[#lines + 1] = string.format("f~%d pc=%08X off=%02X mask=%08X data=%08X",
        frames, reg("PC") or 0, off % 4, mask, data)
    end
  end)
end)
msg("comm write tap ok=" .. tostring(okw) .. " " .. tostring(errw or ""))

local function on_frame()
  frames = frames + 1
  if frames == 2400 then
    msg("forced=" .. forced .. " comm writes=" .. #lines)
    for _, l in ipairs(lines) do msg(l) end
  end
end

local fok = pcall(function() emu.register_frame_done(on_frame, "p21") end)
if not fok then fok = pcall(function() emu.register_frame(on_frame, "p21") end) end
msg("hook ok=" .. tostring(fok))
