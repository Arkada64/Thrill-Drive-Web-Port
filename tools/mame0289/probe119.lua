-- probe119.lua: the object side at frame 1500 - the six 0x30-byte records at [r2+0x570], the
-- per-slot words at [r2+0x604], and a wide window around the object table so the 128 `0021`
-- position triples can be looked for wherever they actually live.
--
-- Why: probe117/118 reproduced the eleven slot blocks of frame 1500 exactly from [r2+0x484], but the
-- other 128 blocks' (x, y, z) exist in no segment slot in 131 frames - they are the object emitter's
-- (0x8002FABC), whose arguments are read from an object struct (`lwz 0x8C(r8)`, `0x90`, `0x94` at
-- 0x8002F294, and three angle words at `[r16+0x0C/+0x10/+0x14]` at 0x8002F3C4). This dumps every
-- candidate that struct could be reached through.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe119.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local r2 = 0x80247AA4
local frames = 0
local want = { [1499] = true, [1500] = true, [1501] = true }

local function words(tag, base, count)
  for i = 0, count - 1, 8 do
    local parts = {}
    for k = i, math.min(i + 7, count - 1) do
      parts[#parts + 1] = string.format("%08X", u32(base + 4 * k))
    end
    print(string.format("[p119] %s+%04X %s", tag, 4 * i, table.concat(parts, " ")))
  end
end

local function tick()
  frames = frames + 1
  if not want[frames] then return end
  local objtab = u32(r2 + 0x570)
  local slots = u32(r2 + 0x604)
  local list = u32(r2 + 0x08)
  print(string.format(
    "[p119] frame=%d objtab=%08X slots=%08X list=%08X o58=%08X o60=%08X o88=%08X o604=%08X",
    frames, objtab, slots, list, u32(r2 + 0x58), u32(r2 + 0x60), u32(r2 + 0x88), slots))
  -- the six 0x30-byte records, exactly as 0x8004F994 walks them: base - 0xC, stride 0x30
  words("objrec", objtab - 0x0C, 0x30 / 4 * 6 + 3)
  -- the per-slot words
  words("slots", slots, 0x100 / 4)
  -- a wide window in each direction from the object table, to find where the triples live
  words("objlo", objtab - 0x800, 0x800 / 4)
  words("objhi", objtab, 0x2000 / 4)
  words("listhead", list, 0x20 / 4)
  if frames == 1500 then
    words("o58", u32(r2 + 0x58), 0x200 / 4)
    words("o60", u32(r2 + 0x60), 0x400 / 4)
    words("o88", u32(r2 + 0x88), 0x200 / 4)
  end
end

emu.register_frame_done(tick, "p119")
