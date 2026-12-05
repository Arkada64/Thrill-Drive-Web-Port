-- probe127.lua: a second capture of the object array at the same frame as probe121, taken through
-- the other read mechanism, so the port's record assertion never leans on the bytes it was fed.
--
-- probe121 read the array word by word (`sp:read_u32` per word) and printed hex to run121.log, which
-- parse121.py turned into dumps/p121-1500-obj.bin. This probe takes the bulk path instead
-- (`sp:read_range`, one binary string) and writes dumps/p127-1500-obj.bin directly, then cross-checks
-- every word against the per-word read - so a truncation, a stride slip or an off-by-one in either
-- route shows up as a mismatch count instead of a silent bad fixture. It also prints the three
-- per-record fields the port has to be supplied (+0x28/+0x34/+0x38), so they can be read off this
-- capture rather than the one the port was fed from.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe127.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local MASK = 0x7FFFFFFF
local BASE = 0x803E3C00
local LEN = 0x2800
local STRIDE = 0x3C
local COUNT = 128

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & MASK) end)
  return ok and type(v) == "number" and v or 0
end

local function w32(data, at)
  local v = 0
  for k = 0, 3 do v = v * 256 + string.byte(data, at + k + 1) end
  return v
end

local frames = 0
local function tick()
  frames = frames + 1
  if frames ~= 1500 then return end

  local ok, data = pcall(function() return sp:read_range(BASE & MASK, (BASE + LEN - 1) & MASK, 8) end)
  if not ok or type(data) ~= "string" then
    print(string.format("[p127] read_range failed: %s", tostring(data)))
    return
  end

  local path = "dumps/p127-1500-obj.bin"
  local f = assert(io.open(path, "wb"))
  f:write(data)
  f:close()

  local differed, checked, sum = 0, 0, 0
  for i = 0, LEN - 1, 4 do
    local word = w32(data, i)
    checked = checked + 1
    if word ~= u32(BASE + i) then differed = differed + 1 end
    sum = (sum * 31 + word) % 0x100000000
  end
  print(string.format("[p127] %s bytes=%d words=%d crosscheck_differed=%d checksum=%08X",
    path, #data, checked, differed, sum))

  -- the three supplied fields, per record, straight out of this capture
  for i = 0, COUNT - 1 do
    local at = 0x3F4 + i * STRIDE
    print(string.format("[p127] rec %03d +28=%08X +34=%08X +38=%08X",
      i, w32(data, at + 0x28), w32(data, at + 0x34), w32(data, at + 0x38)))
  end
end

emu.register_frame_done(tick, "p127")
