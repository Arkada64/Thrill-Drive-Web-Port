-- probe39.lua: who is writing the shared RAM - the host or the DSP?
--
-- probe38 read the CG window through konppc (not through an address-space tap) and found it
-- growing from 6535 to 15006 non-zero words between frames 1200 and 3400, while the host-side
-- write tap stayed at 0 and comm traffic stayed at the boot's 7 writes. That leaves the SHARC as
-- the only candidate writer, which matters: it would mean the CG board is not idle at all, it is
-- generating, and the missing piece is purely the host side never talking to it.
--
-- This probe counts the SHARC's own accesses to shared RAM (data space 0x0400000, which is where
-- konppc wires the DSP view of the banks) and to the comm register, so the growth can be
-- attributed rather than assumed. It also samples the DSP's PC so generation can be correlated
-- with the code it is running.
--
-- Runs under: mame -autoboot_script probe39.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 60

local mame = manager.machine
local dsp = mame.devices[":dsp1"]
local dspace = dsp.spaces["data"]

local frames = 0
local shWrite, shRead, commWrite, commRead = 0, 0, 0, 0
local firstWrite, firstComm = nil, nil
local last = { 0, 0, 0, 0 }

local function reg(name)
  local ok, v = pcall(function() return dsp.state[name].value end)
  if ok then return v end
  return nil
end

-- The DSP's shared-RAM window. konppc maps the banks at 0x0400000 for the SHARC; 0x10000 covers
-- both banks, mirroring how the host sees one at a time.
pcall(function()
  dspace:install_write_tap(0x0400000, 0x041FFFF, "p39shw", function(off, data, mask)
    shWrite = shWrite + 1
    if not firstWrite then
      firstWrite = string.format("f=%d %06X<-%08X&%08X", frames, off, data, mask)
    end
    return data
  end)
  dspace:install_read_tap(0x0400000, 0x041FFFF, "p39shr", function(off, data, mask)
    shRead = shRead + 1
    return data
  end)
end)

-- The comm register as the SHARC sees it, if it is inside the same data window's neighbours.
pcall(function()
  dspace:install_write_tap(0x0402000, 0x0403FFF, "p39cmw", function(off, data, mask)
    commWrite = commWrite + 1
    if not firstComm then
      firstComm = string.format("w f=%d %06X<-%08X&%08X", frames, off, data, mask)
    end
    return data
  end)
  dspace:install_read_tap(0x0402000, 0x0403FFF, "p39cmr", function(off, data, mask)
    commRead = commRead + 1
    return data
  end)
end)

local function tick()
  frames = frames + 1
  if frames % 600 == 0 then
    print(string.format(
      "[p39] f=%d dsp shared r/w=%d/%d (+%d/+%d) comm r/w=%d/%d pc=%05X",
      frames, shRead, shWrite, shRead - last[1], shWrite - last[2], commRead, commWrite,
      reg("PC") or 0))
    last = { shRead, shWrite, commRead, commWrite }
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p39") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p39") end) end
print("[p39] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    print(string.format("[p39] stop f=%d dsp shared r/w=%d/%d comm r/w=%d/%d", frames, shRead, shWrite, commRead, commWrite))
    print("[p39] first shared write: " .. tostring(firstWrite))
    print("[p39] first comm access: " .. tostring(firstComm))
  end)
end)
