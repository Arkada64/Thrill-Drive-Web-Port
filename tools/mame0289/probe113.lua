-- probe113.lua: where do the 0037 operands live? Frame 1800 carries the command nine times, with
-- operands FF00 0000 and FFC0 C0C0 (and one 0000 0000). If those words come from the game's own
-- tables rather than from registers computed on the fly, they are in main RAM at frame 1800 and a
-- word scan will find them.
--
-- Also dumps the object-side pointers the display-list pass reads ([r2+0x58], [r2+0x570],
-- [r2+0x604]) so the scan hits can be attributed to a structure.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 40
--                                        -autoboot_script probe113.lua

local mame = manager.machine
local sp = mame.devices[":maincpu"].spaces["program"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local r2 = 0x80247AA4
local frames = 0
local WANT = { [0xFF000000] = "FF000000", [0xFFC0C0C0] = "FFC0C0C0", [0x00C0C0C0] = "00C0C0C0" }

local function dumpWindow(tag, base, length)
  for off = 0, length - 4, 4 do
    local v = u32(base + off)
    if v ~= 0 then
      print(string.format("[p113] %s %08X = %08X", tag, base + off, v))
    end
  end
end

local function scan(tag, from, to)
  local hits = 0
  for a = from, to - 4, 4 do
    local v = u32(a)
    local name = WANT[v]
    if name then
      hits = hits + 1
      if hits <= 24 then
        print(string.format("[p113] %s HIT %08X = %s  ctx %08X %08X %08X", tag, a, name,
          u32(a - 8), u32(a + 4), u32(a + 8)))
      end
    end
  end
  print(string.format("[p113] %s scanned %08X-%08X hits=%d", tag, from, to, hits))
end

emu.register_frame_done(function()
  frames = frames + 1
  if frames ~= 1800 then return end
  local obj = u32(r2 + 0x58)
  local slots = u32(r2 + 0x570)
  local per = u32(r2 + 0x604)
  print(string.format("[p113] f=1800 obj=%08X slots=%08X per=%08X", obj, slots, per))
  if obj >= 0x80000000 and obj < 0x80400000 then
    dumpWindow("OBJ", obj, 0x400)
  end
  if slots >= 0x80000000 and slots < 0x80400000 then
    dumpWindow("SLOT", slots, 0x140)
  end
  if per >= 0x80000000 and per < 0x80400000 then
    dumpWindow("PER", per, 0x40)
  end
  scan("LOW", 0x80240000, 0x80280000)
  scan("MID", 0x80080000, 0x800C0000)
end, "p113")
