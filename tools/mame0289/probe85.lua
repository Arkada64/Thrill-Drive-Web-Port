-- probe85.lua: the state the init call at 0x80002268 leaves, sampled per frame.
-- The routine clears 0x1C34 bytes at [r2+0x58] (0x80251BAC), writes its header, fills four
-- 0xFFFFFFFF marks 0x1F4 apart from [r2+0x68], and drives the LAN windows; the handshake has long
-- udelay loops, so the transition has to be found frame by frame.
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

local POOL, POOLN, P68 = 0x80251BAC, 0x1C34, 0x802537E4
local frames = 0
local last = ""
local function tick()
  frames = frames + 1
  if frames < 500 or frames > 720 then return end
  if frames % 2 ~= 0 then return end
  local sum = 0
  for i = 0, POOLN - 1 do sum = (sum + u8(POOL + i)) & 0xFFFF end
  local line = string.format(
    "[p85] f=%d sum=%04X hdr=%s mark=%s|%s|%s|%s led=%s l1_40=%s l2=%s t54=%08X",
    frames, sum, hex(POOL, 0x20),
    hex(P68, 4), hex(P68 + 0x1F4, 4), hex(P68 + 0x3E8, 4), hex(P68 + 0x5DC, 4),
    hex(0x7D010000, 2), hex(0x7D040040, 1), hex(0x7D050004, 0x1A),
    u32(0x80247AA4 + 0x54))
  if line ~= last then
    print(line)
    last = line
  end
end
emu.register_frame_done(tick, "p85")
