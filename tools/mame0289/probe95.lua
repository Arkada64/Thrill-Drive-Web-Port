-- probe95.lua: what 0x8004FAF4, 0x800506D8 and 0x80001158 leave behind.
-- All three are RAM (and global-block) writers: 0x8004FAF4 zeroes six records of 0x30 bytes from
-- [r2+0x570], 0x800506D8 clears global+0x114..+0x120 and an 8-byte block at [r2+0x58C], and
-- 0x80001158 is `isync; blr` with no state at all. This reads the regions at frames either side
-- of the init calls so the moment each lands is measured, not assumed.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end
local function u8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or -1
end
local function hex(a, n)
  local t = {}
  for i = 0, n - 1 do t[#t + 1] = string.format("%02X", u8(a + i) & 0xFF) end
  return table.concat(t)
end
local wanted = { 500, 560, 580, 600, 620, 700 }
local next_at = 1
local frames = 0
local function tick()
  frames = frames + 1
  if next_at > #wanted or frames ~= wanted[next_at] then return end
  next_at = next_at + 1
  local r2 = 0x80247AA4
  local g = u32(r2 + 0x04)
  local a = u32(r2 + 0x570)
  local tail = u32(r2 + 0x574)
  local blk = u32(r2 + 0x58C)
  local b590 = u32(r2 + 0x590)
  print(string.format("[p95] f=%d global=%08X A=%08X tail=%08X blk=%08X p590=%08X", frames, g, a, tail, blk, b590))
  print(string.format("[p95] f=%d global+0x110..0x124 %s", frames, hex(g + 0x110, 0x14)))
  if a >= 0x80000000 and a < 0x80400000 then
    local words = {}
    for i = 0, 5 do
      local at = a + 0x24 + i * 0x30
      words[#words + 1] = string.format("%08X", u32(at))
    end
    print(string.format("[p95] f=%d A+0x24.. records %s", frames, table.concat(words, " ")))
  end
  if tail >= 0x80000000 and tail < 0x80400000 then
    print(string.format("[p95] f=%d tail[0] %08X %s", frames, u32(tail), hex(tail, 8)))
  end
  if blk >= 0x80000000 and blk < 0x80400000 then
    print(string.format("[p95] f=%d blk[0..8] %s (u32 %08X)", frames, hex(blk, 8), u32(blk)))
  end
  if b590 >= 0x80000000 and b590 < 0x80400000 then
    print(string.format("[p95] f=%d [0x590]-> %08X", frames, u32(b590)))
  end
end
emu.register_frame_done(tick, "p95")
