-- probe52.lua: what does the 2D init at 0x80050A28 leave behind?
--
-- The routine at 0x80050A28 is the boot call at 0x8000225C. From the image it does five things:
--
--   1. 0x80050B6C: twelve halfwords of geometry into [global+816 .. +840]
--   2. 0x80034040(0x74038000, 0x2000) then (0x74020000, 0x6000): 128 KB of tile RAM zeroed
--      (0x80034040 is a word-at-a-time memset32: `stwu r4,[r3+4]` / `bdnz`)
--   3. four passes of 0x80034040(0x74040000, 0x10000) = 256 KB of char RAM each, with a bank
--      select at 0x74010032 between passes and watchdog kicks on the odd ones
--   4. 0x80050CE8 / 0x80050C1C / 0x80050BD4: font expansion into char RAM and five constants
--      into tile RAM (0x74038004 = 0x1FFFE, +0x400 = 0x3E, +0x800 = 0x7C0, +0xC00 = 0x7FE,
--      0x74038008 = 0)
--   5. register-window writes at 0x74010030/0x74010032/0x74010034/0x74010062, the CG control
--      byte through 0x7D010007, and two flags in the global block
--
-- This probe reads the results rather than the traffic, because the write taps on this driver are
-- not trustworthy (probe50/51 reported addresses that match neither the tap nor the instruction).
-- Reads do not fire taps, and RAM does not lie:
--
--   - the geometry halfwords before and after the init,
--   - the five tile-RAM control words and a census of non-zero bytes in both RAMs,
--   - the font source pointers [r2+1432] / [r2+1436] / [r2+1440] and the 16-entry nibble table,
--   - the 0x7401003x window, which hornet_map does not decode at all,
--   - the CG comm register, which 0x80050A28 writes a halfword of.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 90
--                                        -autoboot_script probe52.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local dumped = {}

local function state(name)
  local ok, entry = pcall(function() return cpu.state[name] end)
  if not ok or entry == nil then return nil end
  local ok2, v = pcall(function() return entry.value end)
  if ok2 and type(v) == "number" then return v end
  return nil
end

local function rd8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return nil
end

local function rd16(a)
  local ok, v = pcall(function() return sp:read_u16(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return nil
end

local function rd32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return nil
end

-- non-zero census over a window, sampling every `step` bytes
local function census(base, size, step)
  local nz, total = 0, 0
  for off = 0, size - 1, step do
    total = total + 1
    local v = rd8(base + off)
    if v and v ~= 0 then nz = nz + 1 end
  end
  return nz, total
end

local function fmt(v, w)
  if v == nil then return "?" end
  return string.format("%0" .. (w or 4) .. "X", v)
end

local function dumpScene(tag)
  local r2 = state("R2")
  if not r2 then
    print("[p52] " .. tag .. ": no R2")
    return
  end
  local g = rd32(r2 + 4)
  print(string.format("[p52] %s f=%d R2=%08X global=%s", tag, frames, r2, fmt(g, 8)))

  -- 1. geometry halfwords at global+816..842
  local geo = {}
  for off = 816, 842, 2 do geo[#geo + 1] = fmt(rd16(g + off)) end
  print("[p52]   global+816..842: " .. table.concat(geo, " "))

  -- 2. tile RAM control words + census
  local ctl = {}
  for _, a in ipairs({ 0x74038000, 0x74038004, 0x74038008, 0x74038404, 0x74038804, 0x74038C04 }) do
    ctl[#ctl + 1] = string.format("%08X=%s", a, fmt(rd32(a), 8))
  end
  print("[p52]   tile ctl: " .. table.concat(ctl, " "))
  local tnz, tt = census(0x74020000, 0x20000, 0x100)
  local cnz, ct = census(0x74040000, 0x40000, 0x100)
  print(string.format("[p52]   census every 0x100: tile %d/%d nonzero, char %d/%d nonzero", tnz, tt, cnz, ct))

  -- 3. the register window hornet_map does not decode
  print(string.format("[p52]   74010030=%s 74010032=%s 74010034=%s 74010062=%s (u16 at +0x10 offset window)",
    fmt(rd16(0x74010030)), fmt(rd16(0x74010032)), fmt(rd16(0x74010034)), fmt(rd16(0x74010062))))
  print(string.format("[p52]   74000000=%s 74000004=%s 74000008=%s (k037122 reg file)",
    fmt(rd16(0x74000000)), fmt(rd16(0x74000004)), fmt(rd16(0x74000008))))

  -- 4. font sources and the nibble table
  local p432, p436, p440 = rd32(r2 + 1432), rd32(r2 + 1436), rd32(r2 + 1440)
  print(string.format("[p52]   [r2+1432]=%s [r2+1436]=%s [r2+1440]=%s",
    fmt(p432, 8), fmt(p436, 8), fmt(p440, 8)))
  if p432 then
    local tbl = {}
    for i = 0, 15 do tbl[#tbl + 1] = fmt(rd16(p432 + i * 2)) end
    print("[p52]   nibble table: " .. table.concat(tbl, " "))
  end
  if p436 then
    local bytes = {}
    for i = 0, 15 do bytes[#bytes + 1] = fmt(rd8(p436 + i), 2) end
    print("[p52]   font src[0..15]: " .. table.concat(bytes, " "))
  end

  -- 5. the comm register and the flags
  print(string.format("[p52]   780C0000=%s global+772=%s global+842=%s global+11=%s global+34=%s",
    fmt(rd32(0x780C0000), 8), fmt(rd32(g + 772), 8), fmt(rd8(g + 842), 2), fmt(rd8(g + 11), 2),
    fmt(rd32(g + 34), 8)))
  print(string.format("[p52]   78000000..2F=%s %s %s %s %s %s %s %s",
    fmt(rd32(0x78000000), 8), fmt(rd32(0x78000004), 8), fmt(rd32(0x78000008), 8),
    fmt(rd32(0x7800000C), 8), fmt(rd32(0x78000010), 8), fmt(rd32(0x78000014), 8),
    fmt(rd32(0x78000018), 8), fmt(rd32(0x7800001C), 8)))
end

local function tick()
  frames = frames + 1
  for _, f in ipairs({ 300, 700, 1500 }) do
    if frames == f and not dumped[f] then
      dumped[f] = true
      dumpScene("scene@" .. f)
    end
  end
  if frames % 900 == 0 then print(string.format("[p52] mark f=%d pc=%s", frames, fmt(state("PC"), 8))) end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p52") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p52") end) end
print("[p52] hook ok=" .. tostring(hooked))

pcall(function()
  emu.register_stop(function()
    print("[p52] stop f=" .. frames)
    dumpScene("scene@stop")
  end)
end)
