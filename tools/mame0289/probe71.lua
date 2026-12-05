-- probe71.lua: exact offsets of the tile RAM writes, and what tile RAM holds when.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 13
--                                        -autoboot_script probe71.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local prg = cpu.state["PC"]

local frames = 0
local function pc()
  local ok, v = pcall(function() return prg.value end)
  if ok and type(v) == "number" then return v end
  return 0
end

local stats = {}
local samples = {}

local function addTap(base, size, label)
  pcall(function()
    sp:install_write_tap(base, base + size - 1, label, function(offset, data, mask)
      local key = label
      local s = stats[key]
      if not s then
        s = { count = 0, min = 0x7fffffff, max = -1, pcs = {}, first = {} }
        stats[key] = s
      end
      s.count = s.count + 1
      local rel = offset - base
      if rel < s.min then s.min = rel end
      if rel > s.max then s.max = rel end
      local p = pc()
      s.pcs[p] = (s.pcs[p] or 0) + 1
      if #s.first < 3 and s.count <= 3 then
        s.first[#s.first + 1] = string.format("f%d %06X +%05X=%08X", frames, p, rel, data & 0xffffffff)
      end
      return data
    end)
  end)
end

addTap(0x74020000, 0x10000, "tile_lo")
addTap(0x74030000, 0x10000, "tile_hi")

local function nonzero(base, len)
  local n = 0
  for a = base, base + len - 4, 4 do
    local ok, v = pcall(function() return sp:read_u32(a) end)
    if ok and type(v) == "number" and v ~= 0 then n = n + 1 end
  end
  return n
end

local function report(tag)
  for key, s in pairs(stats) do
    local top = {}
    for p, c in pairs(s.pcs) do top[#top + 1] = { p = p, c = c } end
    table.sort(top, function(a, b) return a.c > b.c end)
    local parts = {}
    for i = 1, math.min(4, #top) do parts[#parts + 1] = string.format("%06X:%d", top[i].p, top[i].c) end
    print(string.format("[p71] %s %s n=%d offsets +%05X..+%05X pcs=%s first=%s",
      tag, key, s.count, s.min, s.max, table.concat(parts, " "), table.concat(s.first, " ")))
  end
end

local function tick()
  frames = frames + 1
  if frames == 352 or frames == 372 or frames == 430 or frames == 500 then
    print(string.format("[p71] f%d nonzero: tile+0000=%d tile+8000=%d tile+10000=%d tile+18000=%d",
      frames, nonzero(0x74020000, 0x8000), nonzero(0x74028000, 0x8000),
      nonzero(0x74030000, 0x8000), nonzero(0x74038000, 0x8000)))
  end
  if frames == 520 then report("@f520") end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p71") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p71") end) end
print("[p71] hook ok=" .. tostring(hooked))
