-- probe82.lua: what the init call at 0x80002268 (0x8000D2DC) leaves behind.
-- The routine seeds [r2+0x54] from the timebase, clears 0x1C34 bytes at [r2+0x58], fills four
-- 0xFFFFFFFF marks 0x1F4 apart from [r2+0x68], then calls 0x8000D138 (LAN reset + handshake, which
-- drives 0x7D010004 bit 6 and polls 0x7D040040) and 0x8000D0E0 (ten LANC2 bytes at 0x7D050004..1D).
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
  return -1
end
local function hex(a, n)
  local out = {}
  for i = 0, n - 1 do out[#out + 1] = string.format("%02X", u8(a + i) & 0xFF) end
  return table.concat(out)
end

local frames = 0
local marks = { 420, 460, 470, 472, 474, 476, 478, 480, 485, 490, 500, 520, 600 }
local want = {}
for _, f in ipairs(marks) do want[f] = true end

local function tick()
  frames = frames + 1
  if not want[frames] then return end
  local p54 = u32(0x80247AA4 + 0x54)
  local p58 = u32(0x80247AA4 + 0x58)
  local p68 = u32(0x80247AA4 + 0x68)
  print(string.format("[p82] f=%d p54=%08X p58=%08X p68=%08X", frames, p54, p58, p68))
  if p58 ~= 0 then
    print(string.format("[p82] f=%d hdr=%s", frames, hex(p58, 0x20)))
  end
  if p68 ~= 0 then
    print(string.format("[p82] f=%d marks=%s|%s|%s|%s", frames,
      hex(p68, 4), hex(p68 + 0x1F4, 4), hex(p68 + 0x3E8, 4), hex(p68 + 0x5DC, 4)))
  end
  print(string.format("[p82] f=%d lanc1=%s lanc1_40=%s lanc2=%s", frames,
    hex(0x7D040000, 8), hex(0x7D040040, 4), hex(0x7D050004, 0x1A)))
end
emu.register_frame_done(tick, "p82")
