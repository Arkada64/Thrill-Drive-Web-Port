-- probe129.lua: the object array at frames 1501 and 1530, captured the way probe127/128 captured
-- frames 1500 and 1560 - one bulk `sp:read_range` per frame, written straight to disk, cross-checked
-- in-probe against a per-word `sp:read_u32` loop.
--
-- Why these two frames: §66 left two questions open that need neighbouring captures. (1) Frame 1500
-- and frame 1560 share no positions, so "`+0x34`/`+0x38` are constant per position" has only ever
-- been tested inside one frame; 1501 and 1530 sit close enough that a moving object may still carry
-- the same position in both, which makes the cross-frame test possible. (2) The six halves at
-- `+0x18` are two triples end to end; at 1560 the second one looked like a stale copy of frame 1500's
-- first triple (record 0) but negated (record 1), and only a consecutive frame can test "the previous
-- frame's angles" directly.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe129.lua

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
    print(string.format("[p129] frame=%d read_range failed: %s", frame, tostring(data)))
    return
  end
  local path = string.format("dumps/p129-%d-obj.bin", frame)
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
  print(string.format("[p129] %s frame=%d bytes=%d words=%d crosscheck_differed=%d checksum=%08X",
    path, frame, #data, checked, differed, sum))
end

local frames = 0
local function tick()
  frames = frames + 1
  if frames == 1501 or frames == 1530 then
    capture(frames)
  end
end

emu.register_frame_done(tick, "p129")
