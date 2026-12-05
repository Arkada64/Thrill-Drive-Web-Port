-- probe115.lua: a third display-list frame, so the `0037` pair and the vertex-value rule stop being
-- decided on eight samples. probe102 dumped frames 1500 and 1800 and sampled 2100/2400 but never
-- dumped them (its DUMP table has only the two); this probe dumps 2100 and 2400 in the same format,
-- so either can become tools/fixtures/list-2100.txt without touching the two cited measurements.
--
-- It also censuses the list it dumps: every `0026` window, and for every `0037` command the operand
-- pair in list order plus the 0x18 halfwords that precede it (the object-side values a threshold rule
-- would read). The `-seconds_to_run` below is 55 because 40 s stopped just after frame 2100.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 55
--                                        -autoboot_script probe115.lua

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
local function u8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end

local r2 = 0x80247AA4
local frames = 0
local DUMP = { [2100] = true, [2400] = true }

local function listLength()
  local desc = u32(u32(r2 + 8))
  if desc < 0x80000000 or desc >= 0x80400000 then return 0, 0 end
  local cursor = u32(desc + 0x18)
  if cursor < 0x78000000 or cursor > 0x78010000 then return cursor, 0 end
  return cursor, cursor - 0x78000000
end

local function tick()
  frames = frames + 1
  local g = u32(r2 + 4)
  if not DUMP[frames] then return end
  local cursor, length = listLength()
  print(string.format("[p115] f=%d g18=%02X g13=%02X head=%08X tail=%08X cursor=%08X len=%04X",
    frames, u8(g + 0x18), u8(g + 0x13), u32(g + 0x100), u32(g + 0x104), cursor, length))
  local parts, words = {}, {}
  for off = 0, length - 2, 2 do
    local h = u16(0x78000000 + off)
    words[#words + 1] = h
    parts[#parts + 1] = string.format("%04X", h)
  end
  print(string.format("[p115] f=%d FULL(%04X) %s", frames, length, table.concat(parts, " ")))
  local windows, fills, commands, pairs = 0, 0, 0, {}
  for i = 1, #words do
    if words[i] == 0x0026 then windows = windows + 1 end
    if words[i] == 0x0037 then
      commands = commands + 1
      local pair = string.format("%04X%04X", words[i + 1] or 0, words[i + 2] or 0)
      pairs[#pairs + 1] = pair
      local before = {}
      for j = math.max(1, i - 0x18), i - 1 do before[#before + 1] = string.format("%04X", words[j]) end
      print(string.format("[p115] f=%d CMD %d @+%04X pair=%s before %s", frames, commands,
        (i - 1) * 2, pair, table.concat(before, " ")))
    end
    if words[i] == 0x0056 then fills = fills + 1 end
  end
  print(string.format("[p115] f=%d windows0026=%d cmd0037=%d fill0056=%d pairs=%s", frames, windows,
    commands, fills, table.concat(pairs, ",")))
end
emu.register_frame_done(tick, "p115")
