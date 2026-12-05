-- probe90.lua: the ID block 0x800531F4 copies into global+0x44..+0x4F.
-- The match on the cabinet's NVRAM signature (slot 7, "GK713K*") also copies sig[0..4] to
-- global+0x44..+0x48, sig[8..9] to +0x4A..+0x4B, sig[0xA..0xB] to +0x4C..+0x4D and sets +0x4E = 0x42.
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
local frames = 0
local function tick()
  frames = frames + 1
  if frames == 440 or frames == 700 then
    local g = u32(0x80247AA4 + 0x04)
    print(string.format("[p90] f=%d global=%08X +40..4F=%s +44..4F=%s", frames, g,
      hex(g + 0x40, 0x10), hex(g + 0x44, 0x0c)))
  end
end
emu.register_frame_done(tick, "p90")
