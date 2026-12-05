-- probe100.lua: which code writes the display list, and how much.
--
-- §19.2 says a frame carries ~0x2E00 bytes of list, but not who writes them: `0x8000202C` itself
-- writes 32 bytes (probe 98). This taps the PowerPC's CG shared-RAM window
-- (0x78000000-0x7800FFFF) and records the PC of every write, so each byte is attributed to a
-- routine rather than guessed at. The frame's own cursor and length come from the descriptor at
-- 0x8025030C.
--
-- Prints, every 20 frames: the counter, the cursor, how many writes the window took that frame, and
-- the top writers so far. For four frames it also dumps the list from 0 to the cursor in halfwords,
-- which is what the port's frame is compared against.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 16
--                                        -autoboot_script probe100.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end
local function u16(a)
  local ok, v = pcall(function() return sp:read_u16(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end
-- The register is "pc" (lower case) and cpu.state is only readable from a CPU-context callback like
-- this tap: in a frame notifier the access throws. "PC" does not exist, and reading it with pcall
-- returns nil, which silently turns every attribution into address 0 -- see README.md and §51.
local function pc()
  for _, key in ipairs({ "pc", "PC" }) do
    local ok, v = pcall(function() return cpu.state[key].value end)
    if ok and type(v) == "number" then return v end
  end
  error("pc unreadable: cpu.state is only valid inside a CPU-context callback")
end

local r2 = 0x80247AA4
local writers = {}
local frameWrites = 0
local frames = 0
local LO, HI = 560, 800
local DUMP = { [600] = true, [620] = true, [640] = true, [700] = true }
local dumpOffset = 0
local dumping = false

pcall(function()
  sp:install_write_tap(0x78000000, 0x7800ffff, "cglist", function(offset, data, mask)
    local at = pc()
    writers[at] = (writers[at] or 0) + 1
    frameWrites = frameWrites + 1
  end)
end)

local function listLength()
  local desc = u32(u32(r2 + 8))
  if desc < 0x80000000 or desc >= 0x80400000 then return 0, 0 end
  local cursor = u32(desc + 0x18)
  if cursor < 0x78000000 or cursor > 0x78010000 then return cursor, 0 end
  return cursor, cursor - 0x78000000
end

local function tick()
  frames = frames + 1
  if dumping then
    -- A second frame later is fine: the dump below is taken in one burst from the current contents.
    dumping = false
  end
  if frames < LO or frames > HI then
    frameWrites = 0
    return
  end
  local cursor, length = listLength()
  if frames % 20 == 0 then
    local top = {}
    for at, n in pairs(writers) do top[#top + 1] = { at = at, n = n } end
    table.sort(top, function(a, b) return a.n > b.n end)
    local parts = {}
    for i = 1, math.min(6, #top) do
      parts[#parts + 1] = string.format("%08X:%d", top[i].at, top[i].n)
    end
    print(string.format("[p100] f=%d ctr=%08X cursor=%08X len=%04X writes=%d top=%s",
      frames, u32(u32(r2 + 4) + 0x30), cursor, length, frameWrites, table.concat(parts, " ")))
  end
  if DUMP[frames] then
    local bytes = {}
    for off = 0, length - 2, 2 do bytes[#bytes + 1] = string.format("%04X", u16(0x78000000 + off)) end
    print(string.format("[p100] f=%d LIST %s", frames, table.concat(bytes, " ")))
  end
  frameWrites = 0
end
emu.register_frame_done(tick, "p100")
