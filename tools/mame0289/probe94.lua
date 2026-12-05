-- probe94.lua: when the 2D geometry first reaches global+0x330 and register 0x20.
-- probe 91 sampled every 20-100 frames: global+0x330 is 0 at frame 200 and 70FD 500E at frame 300,
-- which is before the console (352-372) and before the init calls (440-557). This samples every
-- four frames from 100 to 380 and prints only the frames where either changes, so the moment can
-- be read against the boot's known stages: 0x80002CE4 at 213, the console at 352.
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
local function h16(a, n)
  local t = {}
  for i = 0, n - 1 do
    local lo = u8(a + i * 2) & 0xFF
    local hi = u8(a + i * 2 + 1) & 0xFF
    t[#t + 1] = string.format("%04X", (hi << 8) | lo)
  end
  return table.concat(t, " ")
end
local r2 = 0x80247AA4
local frames = 0
local last = ""
local function tick()
  frames = frames + 1
  if frames < 100 or frames > 380 then return end
  local g = u32(r2 + 0x04)
  local line = string.format("g330 %s | regs %s", h16(g + 0x330, 6), h16(0x74000020, 6))
  if line ~= last then
    last = line
    print(string.format("[p94] f=%d global=%08X %s", frames, g, line))
  end
end
emu.register_frame_done(tick, "p94")
