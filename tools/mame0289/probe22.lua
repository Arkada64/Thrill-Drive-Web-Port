-- probe22.lua: what does the boot do after the ADC wait exits, at 0x800a715c?
--
-- probe19 proved the stall is the 0x7d000002 bit-0 poll.  This keeps that override and asks
-- the next question: the code at 0x800a7164 calls 0x80046754, which checksums three blocks
-- inside 0x7d020000-0x7d02bb7 and compares them with the words at 0x7d020010/12/14.  If that
-- returns 0 the boot calls 0x8004c608 (two byte writes to 0x7d010000/1); if not it prints and
-- hangs forever in udelay(0x3d40) at 0x800a7188-0x800a7194.
--
-- So: tap 0x7d020000-0x7d02ffff.  Taps only fire on mapped accesses, so this also answers
-- whether the region is decoded at all.  READTAP lines are the first distinct offsets with
-- their data; the per-second line shows PC and the three comparison words.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local forced = 0
local reads, writes = {}, 0
local order = {}

local function note(kind, off, data, mask)
  local k = string.format("%s:%06X:%08X", kind, off, mask)
  if not reads[k] then
    reads[k] = 0
    if #order < 24 then order[#order + 1] = k .. "=" .. string.format("%08X", data) end
  end
  reads[k] = reads[k] + 1
end

pcall(function()
  sp:install_read_tap(0x7D000000, 0x7D0000FF, "p22adc", function(off, data, mask)
    if (off % 0x100) == 0x00 and mask == 0x0000FF00 then
      forced = forced + 1
      return data & ~mask
    end
    return data
  end)
end)

local rok, rerr = pcall(function()
  sp:install_read_tap(0x7D020000, 0x7D02FFFF, "p22r", function(off, data, mask)
    note("R", off, data, mask)
    return data
  end)
end)
local wok, werr = pcall(function()
  sp:install_write_tap(0x7D020000, 0x7D02FFFF, "p22w", function(off, data, mask)
    writes = writes + 1
    note("W", off, data, mask)
    return data
  end)
end)
print("[p22] read tap ok=" .. tostring(rok) .. " " .. tostring(rerr or ""))
print("[p22] write tap ok=" .. tostring(wok) .. " " .. tostring(werr or ""))

local frames = 0
local function u16(a)
  local o, v = pcall(function() return sp:read_u16(a) end)
  if o then return v end
  return -1
end
local function pc()
  local o, v = pcall(function() return cpu.state["PC"].value end)
  if o then return v end
  return 0
end

local function on_frame()
  frames = frames + 1
  if frames % 120 == 0 then
    print(string.format("[p22] f=%d pc=%08X forced=%d r10=%04X r12=%04X r14=%04X wr=%d",
      frames, pc(), forced, u16(0x7D020010), u16(0x7D020012), u16(0x7D020014), writes))
    local out = {}
    for _, s in ipairs(order) do out[#out + 1] = s end
    if #out > 0 then print("[p22] first " .. table.concat(out, " ")) end
    order = {}
  end
end
local fok = pcall(function() emu.register_frame_done(on_frame, "p22") end)
if not fok then fok = pcall(function() emu.register_frame(on_frame, "p22") end) end
print("[p22] frame hook ok=" .. tostring(fok))
