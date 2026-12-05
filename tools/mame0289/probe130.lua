-- probe130.lua: the object array at frames 1501, 1502 and 1503, captured the way probe127-probe129
-- captured frames 1500, 1501, 1530 and 1560 - one bulk `sp:read_range` per frame, written straight
-- to disk, cross-checked in-probe against a per-word `sp:read_u32` loop.
--
-- Why these frames: §66 shows the second triple at `+0x1E/+0x20/+0x22` equals the previous capture's
-- first triple at 1500->1501 (128/128) but is unchanged in 114/128 records between 1501 and 1530.
-- Consecutive frames are the only way to tell "written on every emit" from "written on a slower
-- schedule": at 1501->1502 and 1502->1503 a per-emit copy must track the first triple every time.
-- Frame 1501 is captured again as a determinism control - it must equal `dumps/p129-1501-obj.bin`
-- byte for byte, or frame numbers are not stable across runs and nothing here can be compared.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe130.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local MASK = 0x7FFFFFFF
local BASE = 0x803E3C00
local LEN = 0x2800

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & MASK) end)
  return ok and type(v) == "number" and v or 0
end

local function w32(data, at)
  local v = 0
  for k = 0, 3 do v = v * 256 + string.byte(data, at + k + 1) end
  return v
end

local function capture(frame)
  local ok, data = pcall(function() return sp:read_range(BASE & MASK, (BASE + LEN - 1) & MASK, 8) end)
  if not ok or type(data) ~= "string" then
    print(string.format("[p130] frame=%d read_range failed: %s", frame, tostring(data)))
    return
  end
  local path = string.format("dumps/p130-%d-obj.bin", frame)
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
  print(string.format("[p130] %s frame=%d bytes=%d words=%d crosscheck_differed=%d checksum=%08X",
    path, frame, #data, checked, differed, sum))
end

local frames = 0
local function tick()
  frames = frames + 1
  if frames >= 1501 and frames <= 1503 then
    capture(frames)
  end
end

emu.register_frame_done(tick, "p130")
