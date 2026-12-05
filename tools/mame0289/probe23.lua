-- probe23.lua: who puts the checksum words into the Timekeeper NVRAM?
--
-- With a fresh nvram directory the boot reads 0x7d020010/12/14 = 0,0000,0000 at f~120 and
-- finds them at 0xFC18/0x92CB/0xFFFF by f~480, yet probe22's write tap over
-- 0x7d020000-0x7d02ffff counted zero writes.  So the store is either outside that range or
-- bypasses the space handler.  This taps writes across the whole 0x7d000000-0x7d05ffff block
-- and prints the first ones with PC, plus the NVRAM words as they change.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local forced, writes = 0, 0
local seen, order = {}, {}

local function note(s)
  if #order < 40 then order[#order + 1] = s end
end

pcall(function()
  sp:install_read_tap(0x7D000000, 0x7D0000FF, "p23adc", function(off, data, mask)
    if (off % 0x100) == 0x00 and mask == 0x0000FF00 then
      forced = forced + 1
      return data & ~mask
    end
    return data
  end)
end)

local wok, werr = pcall(function()
  sp:install_write_tap(0x7D000000, 0x7D05FFFF, "p23w", function(off, data, mask)
    writes = writes + 1
    local k = string.format("%06X", off)
    if not seen[k] then
      seen[k] = 0
      note(string.format("W off=%06X mask=%08X data=%08X pc=%08X", off, mask, data, cpu.state["PC"].value))
    end
    seen[k] = seen[k] + 1
    return data
  end)
end)
print("[p23] write tap ok=" .. tostring(wok) .. " " .. tostring(wok and "" or werr))

local rok, rerr = pcall(function()
  sp:install_read_tap(0x7D020000, 0x7D021FFF, "p23r", function(off, data, mask)
    return data
  end)
end)
print("[p23] read tap ok=" .. tostring(rok) .. " " .. tostring(rok and "" or rerr))

local frames = 0
local function u16(a)
  local o, v = pcall(function() return sp:read_u16(a) end)
  if o then return v end
  return -1
end
local function u8(a)
  local o, v = pcall(function() return sp:read_u8(a) end)
  if o then return v end
  return -1
end

local last = nil
local function on_frame()
  frames = frames + 1
  local a, b, c = u16(0x7D020010), u16(0x7D020012), u16(0x7D020014)
  local now = string.format("%04X/%04X/%04X", a, b, c)
  if now ~= last then
    print(string.format("[p23] f=%d pc=%08X nvram=%s writes=%d", frames, cpu.state["PC"].value, now, writes))
    last = now
  end
  if frames % 120 == 0 then
    print(string.format("[p23] f=%d pc=%08X forced=%d writes=%d b0=%02X b10=%02X",
      frames, cpu.state["PC"].value, forced, writes, u8(0x7D020000), u8(0x7D020010)))
    if #order > 0 then
      print("[p23] " .. table.concat(order, " | "))
      order = {}
    end
  end
end
local fok = pcall(function() emu.register_frame_done(on_frame, "p23") end)
if not fok then fok = pcall(function() emu.register_frame(on_frame, "p23") end) end
print("[p23] hook ok=" .. tostring(fok))
