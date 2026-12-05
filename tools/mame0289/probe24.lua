-- probe24.lua: find the store that initialises the Timekeeper checksum words.
--
-- probe23 installed its write tap over 0x7d000000-0x7d05ffff, which contains the ADC read tap,
-- and the override stopped firing (forced stayed 0 while the boot stalled in udelay).  This
-- version installs the write taps FIRST and the overriding read tap LAST, so nothing is
-- installed over it, and it keeps both taps inside the two mapped windows rather than spanning
-- the unmapped gaps.
--
-- Fresh nvram directory: the words at 0x7d020010/12/14 start at 0 and end up at the complement
-- of each block sum.  Whatever writes them is what this prints.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local forced, adcReads = 0, 0
local nvWrites, nvOrder = 0, {}
local sysWrites, sysSeen = 0, {}

local function pc() return cpu.state["PC"].value end

-- 1. NVRAM writes: every one, first 32 printed with PC
local a, errA = pcall(function()
  sp:install_write_tap(0x7D020000, 0x7D021FFF, "p24nvr", function(off, data, mask)
    nvWrites = nvWrites + 1
    if #nvOrder < 32 then
      nvOrder[#nvOrder + 1] = string.format("%06X m=%08X d=%08X pc=%08X", off, mask, data, pc())
    end
    return data
  end)
end)
print("[p24] nvram write tap ok=" .. tostring(a) .. " " .. tostring(a and "" or errA))

-- 2. sysreg writes: distinct offsets only
local b, errB = pcall(function()
  sp:install_write_tap(0x7D010000, 0x7D01FFFF, "p24sys", function(off, data, mask)
    sysWrites = sysWrites + 1
    local k = string.format("%06X:%08X", off, mask)
    sysSeen[k] = (sysSeen[k] or 0) + 1
    return data
  end)
end)
print("[p24] sysreg write tap ok=" .. tostring(b) .. " " .. tostring(b and "" or errB))

-- 3. NVRAM reads: count only
local c, errC = pcall(function()
  sp:install_read_tap(0x7D020000, 0x7D021FFF, "p24nvrR", function(off, data, mask)
    return data
  end)
end)
print("[p24] nvram read tap ok=" .. tostring(c) .. " " .. tostring(c and "" or errC))

-- 4. the ADC override, installed last so nothing replaces it
local d, errD = pcall(function()
  sp:install_read_tap(0x7D000000, 0x7D0000FF, "p24adc", function(off, data, mask)
    adcReads = adcReads + 1
    if (off % 0x100) == 0x00 and mask == 0x0000FF00 then
      forced = forced + 1
      return data & ~mask
    end
    return data
  end)
end)
print("[p24] adc read tap ok=" .. tostring(d) .. " " .. tostring(d and "" or errD))

local frames = 0
local function u16(addr)
  local o, v = pcall(function() return sp:read_u16(addr) end)
  if o then return v end
  return -1
end

local last
local function on_frame()
  frames = frames + 1
  local w10, w12, w14 = u16(0x7D020010), u16(0x7D020012), u16(0x7D020014)
  local now = string.format("%04X/%04X/%04X", w10, w12, w14)
  if now ~= last then
    print(string.format("[p24] f=%d pc=%08X nvram=%s nvwr=%d", frames, pc(), now, nvWrites))
    last = now
  end
  if frames % 120 == 0 then
    print(string.format("[p24] f=%d pc=%08X forced=%d adcReads=%d nvwr=%d sysw=%d",
      frames, pc(), forced, adcReads, nvWrites, sysWrites))
    if #nvOrder > 0 then
      print("[p24] NVRAM WRITES " .. table.concat(nvOrder, " | "))
      nvOrder = {}
    end
  end
end
local fok = pcall(function() emu.register_frame_done(on_frame, "p24") end)
if not fok then fok = pcall(function() emu.register_frame(on_frame, "p24") end) end
print("[p24] hook ok=" .. tostring(fok))
