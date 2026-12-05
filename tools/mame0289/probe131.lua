-- probe131.lua: the object array at frames 1500 and 1600, taken either side of the watchpoint session
-- in debug-capture.md. The two captures are the "before" and "after" content for reading that log:
-- a hit whose wpdata equals the value in both is a write of the same value, a hit whose data differs
-- is a change.
--
-- Prints a marker every 100 frames so the session can tell how far the machine got, and `done` at
-- frame 1600 - with `-debugger windows` the machine starts stopped and only advances after `go`.
--
-- Runs under: mame.exe thrilldgkk -debug -debugger windows -seconds_to_run 600 -debuglog -log
--                                        -autoboot_script probe131.lua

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

-- emulated time, not a CPU register: `cpu.state` throws outside a tap (README item 2)
local function clock()
  local ok, seconds = pcall(function() return mame.time.seconds end)
  local ok2, atto = pcall(function() return mame.time.attoseconds end)
  if not ok or not ok2 then return "unavailable" end
  return string.format("%d.%018d", seconds, atto)
end

local function capture(frame)
  local ok, data = pcall(function() return sp:read_range(BASE & MASK, (BASE + LEN - 1) & MASK, 8) end)
  if not ok or type(data) ~= "string" then
    print(string.format("[p131] frame=%d read_range failed: %s", frame, tostring(data)))
    return
  end
  local path = string.format("dumps/p131-%d-obj.bin", frame)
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
  print(string.format("[p131] %s frame=%d time=%s bytes=%d words=%d crosscheck_differed=%d checksum=%08X",
    path, frame, clock(), #data, checked, differed, sum))
end

local frames = 0
local function tick()
  frames = frames + 1
  if frames == 1500 or frames == 1600 then
    capture(frames)
  end
  if frames % 100 == 0 then
    print(string.format("[p131] marker frame=%d time=%s", frames, clock()))
  end
  if frames == 1600 then
    print("[p131] done - pause the debugger, then copy debug.log")
  end
end

emu.register_frame_done(tick, "p131")
