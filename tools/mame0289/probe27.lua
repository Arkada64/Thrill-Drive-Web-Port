-- probe27.lua: satisfy the boot's port-2 line, then report how far the machine actually gets.
--
-- The boot waits on bit 0 of 0x7D000002 (`lbz -0x2F7E(r29)` at 0x8000A7130/0x8000A7148, with
-- udelay(16000) between attempts). MAME defines no lane of IN2 for thrilldgkk, so the read comes
-- back 0xFF and `probe26` confirms the CPU is still inside udelay at frame 300
-- (PC=8000AA28) - the machine never reaches the NVRAM gate, the settings unpack or the main loop.
--
-- This probe clears bit 0 of that byte on read and nothing else, so the rest of the byte stays as
-- the board would drive it. It changes no ROM and no memory: it only supplies the one input line
-- the software is blocked on, which is the same thing the port's stub does (`sysreg.js` answers
-- 0xFE at port 2).
--
-- What it found: the override is not needed. The machine leaves the poll by itself around frame
-- 597 (PC 8000AA28 at frame 300, `main queue loop` at 0x800022B4 by frame 597), so the ~10 s the
-- boot spends in udelay is the hardware's own delay, not a hang. The dump therefore has to be
-- taken after that point, which is why it now happens at frame 750.
--
-- Runs under: mame -autoboot_script probe27.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 20

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local forced = 0
local frames = 0
local dumped = false
local seen = {}
local seenOrder = {}

local function reg(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok then return v end
  return nil
end

local function u8(a)
  local ok, v = pcall(function() return sp:read_u8(a) end)
  if ok then return v end
  return nil
end

local function dumpRam()
  dumped = true
  local path = "dumps/ram27.bin"
  local f = assert(io.open(path, "wb"))
  local start, len, chunk = 0x00000000, 0x00400000, 0x1000
  local written = 0
  for a = start, start + len - 1, chunk do
    local ok, data = pcall(function() return sp:read_range(a, a + chunk - 1, 8) end)
    if not ok then
      print(string.format("[p27] ram read failed @%08X: %s", a, tostring(data)))
      break
    end
    f:write(data)
    written = written + chunk
  end
  f:close()
  print(string.format("[p27] %s written (%d bytes) at frame %d, PC=%08X", path, written, frames, reg("PC") or 0))
end

pcall(function()
  sp:install_read_tap(0x7D000000, 0x7D0000FF, "p27port2", function(off, data, mask)
    if (off % 0x100) == 0x02 and mask == 0x0000FF00 then
      forced = forced + 1
      return data & ~mask
    end
    return data
  end)
end)

local function tick()
  frames = frames + 1
  local pc = reg("PC") or 0
  -- Log the first time the CPU reaches each of the boot's known landmarks.
  local marks = {
    [0x8000A7130] = "port2 poll",
    [0x8000A7158] = "poll exit",
    [0x8000A7164] = "nvram gate call",
    [0x8000A7198] = "gate passed -> ledsOff",
    [0x80002200] = "0x80002200 init calls",
    [0x800022B0] = "main queue loop",
    [0x8000A7188] = "gate FAILED (udelay loop)",
  }
  for addr, name in pairs(marks) do
    if not seen[addr] and pc >= addr and pc < addr + 0x40 then
      seen[addr] = true
      seenOrder[#seenOrder + 1] = string.format("%s@f%d", name, frames)
      print(string.format("[p27] f=%d reached %s (pc=%08X forced=%d)", frames, name, pc, forced))
    end
  end
  -- The port-2 line clears around frame 597 on its own (see the landmark log), so the dump has to
  -- happen after that to contain the boot's results at all.
  if frames == 750 and not dumped then dumpRam() end
end

local ok = pcall(function() emu.register_frame_done(tick, "p27") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p27") end) end
print("[p27] hook ok=" .. tostring(ok) .. " port2 override installed")

pcall(function()
  emu.register_stop(function()
    if not dumped then dumpRam() end
    print(string.format("[p27] stop: frames=%d forced=%d landmarks=%s", frames, forced, table.concat(seenOrder, ", ")))
    print(string.format("[p27] 0x7d020010=%04X 0x7d020012=%04X 0x7d020014=%04X", u8(0x7D020011) or 0, 0, 0))
  end)
end)
