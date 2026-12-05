-- probe79.lua: the live settings record, and whether 0x80052554 ever runs.
--
-- 0x80052554 is called from 0x80002228 only when 0x80052E78 reports the record incomplete (any of
-- record 0x20-0x26 still 0xFF). It copies NVRAM 0x20 (0x38 bytes) to the stack, fills the unset
-- fields with menu defaults, and flushes the record back through 0x800469DC on exit.
--
-- The live record is [r2+1316]: r2 = 0x80247AA4, so the pointer lives at 0x80247FC8. This prints
-- that pointer, the 0x38-byte record it points at, and the NVRAM record, across the boot.
--
--   mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12
--                     -autoboot_script probe79.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return 0
end

local function u8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return 0
end

local function hex(a, n)
  local out = {}
  for i = 0, n - 1 do out[#out + 1] = string.format("%02X", u8(a + i)) end
  return table.concat(out)
end

local LIVE_POINTER = 0x80247FC8
local NVRAM_RECORD = 0x7D020020

local frames = 0
local marks = {}
for _, f in ipairs({ 150, 190, 200, 205, 208, 210, 212, 215, 218, 220, 225, 240, 300, 420, 490, 600 })
do
  marks[f] = true
end

local function tick()
  frames = frames + 1
  if not marks[frames] then return end
  local live = u32(LIVE_POINTER)
  print(string.format("[p79] f=%d liveptr=%08X live=%s", frames, live, hex(live, 0x38)))
  print(string.format("[p79] f=%d nvrec=%s", frames, hex(NVRAM_RECORD, 0x38)))
end

emu.register_frame_done(tick, "p79")
