-- probe34.lua: what is the machine actually doing at 60 s, and is it alive at all?
--
-- probe33 shows the game never reads IN2 (the coin/service port at 0x7D000002) in 100 s of
-- runtime: 8 reads of the whole I/O window, +00 (IN1) seven times and +04 (DSW) once. So the
-- "does a credit start attract mode" question cannot even be asked yet - the software never
-- looks at the coin line. It also never draws again after the boot's screen clear (tile writes
-- stuck at 4096, K001604 register writes stuck at 24), so the 2D renderer is idle too.
--
-- That points at the frame loop rather than at the CG path. This probe measures liveness:
--
--   1. Work RAM writes per interval, at both mirrors (0x00000000 and 0x80000000). A running
--      game writes a lot every frame; a stuck one writes nothing.
--   2. A PC histogram sampled once per frame, to see which pages the CPU spends its time in.
--   3. A work RAM dump at frame 4000 (`dumps/ram34.bin`, same layout as ram27.bin) so the loop
--      can be disassembled with the port's own ppcdis.py.
--
-- Runs under: mame -autoboot_script probe34.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 80

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local writesLo, writesHi = 0, 0
local lastLo, lastHi = 0, 0
local pcHist = {}
local srr0Seen = {}
local dumped = false

local function reg(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok then return v end
  return nil
end

pcall(function()
  sp:install_write_tap(0x00000000, 0x003FFFFF, "p34lo", function(off, data, mask)
    writesLo = writesLo + 1
    return data
  end)
  sp:install_write_tap(0x80000000, 0x803FFFFF, "p34hi", function(off, data, mask)
    writesHi = writesHi + 1
    return data
  end)
end)

local function dumpRam()
  dumped = true
  local path = "dumps/ram34.bin"
  local f = assert(io.open(path, "wb"))
  local start, len, chunk = 0x00000000, 0x00400000, 0x1000
  local written = 0
  for a = start, start + len - 1, chunk do
    local ok, data = pcall(function() return sp:read_range(a, a + chunk - 1, 8) end)
    if not ok then
      print(string.format("[p34] read failed @%08X: %s", a, tostring(data)))
      break
    end
    f:write(data)
    written = written + chunk
  end
  f:close()
  print(string.format("[p34] %s written (%d bytes) at frame %d, PC=%08X",
    path, written, frames, reg("PC") or 0))
end

local function tick()
  frames = frames + 1

  local pc = reg("PC") or 0
  local page = math.floor(pc / 0x1000) * 0x1000
  pcHist[page] = (pcHist[page] or 0) + 1

  local s = reg("SRR0")
  if s then srr0Seen[s] = (srr0Seen[s] or 0) + 1 end

  if frames % 600 == 0 then
    print(string.format("[p34] f=%d ram writes lo=%d (+%d) hi=%d (+%d) pc=%08X",
      frames, writesLo, writesLo - lastLo, writesHi, writesHi - lastHi, pc))
    lastLo, lastHi = writesLo, writesHi
  end

  if frames == 1200 then
    local top = {}
    for page, n in pairs(pcHist) do top[#top + 1] = { page, n } end
    table.sort(top, function(a, b) return a[2] > b[2] end)
    local parts = {}
    for i = 1, math.min(8, #top) do
      parts[#parts + 1] = string.format("%08X x%d", top[i][1], top[i][2])
    end
    print("[p34] pc pages f0-1200: " .. table.concat(parts, " "))
    pcHist = {}
  end

  if frames == 4000 then dumpRam() end
end

local ok = pcall(function() emu.register_frame_done(tick, "p34") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p34") end) end
print("[p34] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    if not dumped then dumpRam() end
    local top = {}
    for page, n in pairs(pcHist) do top[#top + 1] = { page, n } end
    table.sort(top, function(a, b) return a[2] > b[2] end)
    local parts = {}
    for i = 1, math.min(8, #top) do parts[#parts + 1] = string.format("%08X x%d", top[i][1], top[i][2]) end
    print("[p34] pc pages last window: " .. table.concat(parts, " "))
    local s = {}
    for a, n in pairs(srr0Seen) do s[#s + 1] = string.format("%08X x%d", a, n) end
    table.sort(s)
    print("[p34] srr0 values: " .. table.concat(s, " ") .. string.format(" srr1=%08X", reg("SRR1") or 0))
  end)
end)
