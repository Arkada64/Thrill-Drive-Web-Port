-- probe28.lua: does anything ever load the SHARC's program, and does the host talk to the CG board
-- after the boot?
--
-- `probe.lua` dumped dsp1 program space (0x20000-0x2FFFF) at periodic calls 60, 240 and 700 and
-- found it all zero every time. That is suspicious in two ways: the snapshots at 60 and 240 are
-- taken while the PowerPC is still inside udelay (it only reaches the post-init loop at ~frame
-- 597), and the third is after - so the emptiness is not just "too early".
--
-- This probe answers three separate questions:
--
--   1. Does anything ever WRITE dsp1 program space? A write tap over the whole program RAM counts
--      every store and prints the first few addresses, whoever makes them (the DSP itself or the
--      host through the PCI bridge).
--   2. What is the DSP doing? PC, PCSTK, MODE1, IMASK and USTAT1 are printed at intervals, so a
--      halted/reset DSP can be told apart from one spinning in an idle loop.
--   3. Does the PowerPC talk to the CG board after the boot? Reads and writes in
--      0x78000000-0x7800FFFF (shared RAM) and 0x780C0000-0x780C0003 (comm) are counted per
--      interval, with the first values printed.
--
-- Runs under: mame -autoboot_script probe28.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 30

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local dsp = mame.devices[":dsp1"]
local sp = cpu.spaces["program"]
local prog = dsp.spaces["program"]

local frames = 0
local progWrites = 0
local progFirst = {}
local sharedReads, sharedWrites, commReads, commWrites = 0, 0, 0, 0
local firstShared, firstComm = nil, nil

local function reg(dev, name)
  local ok, v = pcall(function() return dev.state[name].value end)
  if ok then return v end
  return nil
end

local function hex(v, w)
  if v == nil then return "????????" end
  return string.format("%0" .. (w or 8) .. "X", v)
end

-- 1. every store into SHARC program RAM
pcall(function()
  prog:install_write_tap(0x20000, 0x2FFFF, "p28prog", function(off, data, mask)
    progWrites = progWrites + 1
    if #progFirst < 12 then
      progFirst[#progFirst + 1] = string.format("%05X<-%04X", off, data & 0xffff)
    end
    return data
  end)
end)

-- 3. host <-> CG board traffic
pcall(function()
  sp:install_read_tap(0x78000000, 0x7800FFFF, "p28shr", function(off, data, mask)
    sharedReads = sharedReads + 1
    if not firstShared then firstShared = string.format("read %06X = %08X", off & 0xFFFF, data & 0xFFFFFFFF) end
    return data
  end)
  sp:install_write_tap(0x78000000, 0x7800FFFF, "p28shw", function(off, data, mask)
    sharedWrites = sharedWrites + 1
    if not firstShared then firstShared = string.format("write %06X = %08X", off & 0xFFFF, data & 0xFFFFFFFF) end
    return data
  end)
  sp:install_read_tap(0x780C0000, 0x780C0003, "p28cmr", function(off, data, mask)
    commReads = commReads + 1
    if not firstComm then firstComm = string.format("read %X = %02X", off & 3, data & 0xFF) end
    return data
  end)
  sp:install_write_tap(0x780C0000, 0x780C0003, "p28cmw", function(off, data, mask)
    commWrites = commWrites + 1
    if not firstComm then firstComm = string.format("write %X = %02X", off & 3, data & 0xFF) end
    return data
  end)
end)

local function report(tag)
  local nonzero = 0
  local first = -1
  for a = 0x20000, 0x2FFFF, 2 do
    local ok, v = pcall(function() return prog:read_u16(a) end)
    if ok and v ~= 0 then
      nonzero = nonzero + 1
      if first < 0 then first = a end
    end
  end
  print(string.format(
    "[p28] %s f=%d dspPC=%s PCSTK=%d MODE1=%s IMASK=%s prog_nonzero=%d first=%s progWrites=%d",
    tag, frames, hex(reg(dsp, "PC"), 5), reg(dsp, "PCSTKP") or -1,
    hex(reg(dsp, "MODE1"), 4), hex(reg(dsp, "IMASK"), 4), nonzero,
    first >= 0 and string.format("%05X", first) or "none", progWrites))
  print(string.format("[p28] %s shared r/w=%d/%d comm r/w=%d/%d firstShared=%s firstComm=%s",
    tag, sharedReads, sharedWrites, commReads, commWrites,
    firstShared or "none", firstComm or "none"))
  if #progFirst > 0 then print("[p28] program writes: " .. table.concat(progFirst, " ")) end
end

local function tick()
  frames = frames + 1
  if frames == 400 or frames == 700 or frames == 1000 or frames == 1500 then report("f" .. frames) end
end

local ok = pcall(function() emu.register_frame_done(tick, "p28") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p28") end) end
print("[p28] hook ok=" .. tostring(ok) .. " taps: prog-write, shared r/w, comm r/w")

pcall(function()
  emu.register_stop(function()
    report("stop")
    local f = io.open("dumps/p28_prog.bin", "wb")
    if f then
      for a = 0x20000, 0x2FFFF, 0x1000 do
        local good, chunk = pcall(function() return prog:read_range(a, a + 0xFFF, 8) end)
        if good then f:write(chunk) end
      end
      f:close()
      print("[p28] dumps/p28_prog.bin written")
    end
  end)
end)
