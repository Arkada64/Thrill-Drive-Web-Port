-- probe128.lua: the object array at frame 1560, captured exactly the way probe127 captured frame
-- 1500, so the two dumps can be compared without a change of method hiding a change of content.
--
-- One bulk `sp:read_range` written straight to dumps/p128-1560-obj.bin, cross-checked in-probe against
-- a per-word `sp:read_u32` loop (the route probe121 used for frame 1500). §64 reported from the
-- write-tap run that the array changes between 1500 and 1560 and that the `pos - view` subtraction
-- stops being one triple there; this capture is the direct measurement of both, on the same 0x2800
-- window and the same addresses.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe128.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local MASK = 0x7FFFFFFF
local BASE = 0x803E3C00
local LEN = 0x2800
local STRIDE = 0x3C
local COUNT = 128
local FRAME = 1560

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
  if frames ~= FRAME then return end

  local ok, data = pcall(function() return sp:read_range(BASE & MASK, (BASE + LEN - 1) & MASK, 8) end)
  if not ok or type(data) ~= "string" then
    print(string.format("[p128] read_range failed: %s", tostring(data)))
    return
  end

  local path = "dumps/p128-1560-obj.bin"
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
  print(string.format("[p128] %s frame=%d bytes=%d words=%d crosscheck_differed=%d checksum=%08X",
    path, FRAME, #data, checked, differed, sum))

  for i = 0, COUNT - 1 do
    local at = 0x3F4 + i * STRIDE
    print(string.format("[p128] rec %03d +28=%08X +34=%08X +38=%08X", i,
      w32(data, at + 0x28), w32(data, at + 0x34), w32(data, at + 0x38)))
  end
end

emu.register_frame_done(tick, "p128")
