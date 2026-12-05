-- probe38.lua: what work does the game actually post after the boot?
--
-- probe37 corrects an earlier misreading: the queue DOES move. Head and tail advance together
-- (0 -> 1 -> 2 -> 4 at frames 659/843/881, then a burst 5,6,7,8,12,16,20 between frames 2503 and
-- 2783, 120 moves by frame 3000). probe34's "0 further work-RAM stores" was wrong because the
-- driver puts work RAM behind ppcdrc_add_fastram, which compiles RAM accesses inline and so can
-- bypass address-space taps. Reading the queue through sp:read_u32 is not affected.
--
-- So the machine is alive but posting only ~3 messages a second, and never reads the inputs.
-- This probe decodes those messages. From the dispatcher at 0x8008A71C:
--
--   base  = [r2+4]
--   head  = [base+0x100], tail = [base+0x104]
--   entry = [base+0x80 + (head & 31) * 4]
--   dispatch: bl 0x800146B4(entry)
--
-- so logging the entry at each newly advanced tail index shows the message payloads, and the PC
-- histogram shows which handlers run.
--
-- Runs under: mame -autoboot_script probe38.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 60

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local lastTail = nil
local logged = 0
local pcHist = {}

local function reg(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok then return v end
  return nil
end

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a) end)
  if ok then return v end
  return nil
end

local function queueState()
  local r2 = reg("R2")
  if r2 == nil then return nil end
  local base = u32(r2 + 4)
  if base == nil then return nil end
  return base, u32(base + 0x100), u32(base + 0x104)
end

-- Independent check of the CG claim: read shared RAM and the comm register through the device
-- (sp:read_u32 goes through konppc, so fastram cannot hide it) and snapshot the whole window.
local function sharedStats(tag)
  local words, nonzero = 0, 0
  local first = nil
  for a = 0x78000000, 0x7800FFFF, 4 do
    local v = u32(a)
    if v then
      words = words + 1
      if v ~= 0 then
        nonzero = nonzero + 1
        if not first then first = string.format("%06X=%08X", a & 0xFFFF, v) end
      end
    end
  end
  print(string.format("[p38] %s f=%d shared nonzero=%d/%d first=%s comm=%08X",
    tag, frames, nonzero, words, first or "none", u32(0x780C0000) or 0))
  local f = io.open("dumps/shared38_" .. tag .. ".bin", "wb")
  if f then
    for a = 0x78000000, 0x7800FFFF, 0x1000 do
      local ok, data = pcall(function() return sp:read_range(a, a + 0xFFF, 8) end)
      if ok then f:write(data) end
    end
    f:close()
  end
end

local function tick()
  frames = frames + 1

  if frames == 1200 then sharedStats("a") end
  if frames == 3400 then sharedStats("b") end

  local pc = reg("PC") or 0
  local page = math.floor(pc / 0x1000) * 0x1000
  pcHist[page] = (pcHist[page] or 0) + 1

  local base, head, tail = queueState()
  if base and tail and lastTail and tail ~= lastTail and logged < 40 then
    local old, new = lastTail, tail
    if new > old and new - old < 40 then
      for t = old, new - 1 do
        local entry = u32(base + 0x80 + (t % 32) * 4)
        print(string.format("[p38] f=%d msg[%d] = %08X (head=%d tail=%d)",
          frames, t, entry or 0, head or -1, new))
        logged = logged + 1
      end
    else
      print(string.format("[p38] f=%d tail jump %d -> %d head=%d", frames, old, new, head or -1))
    end
  end
  if tail then lastTail = tail end

  if frames % 600 == 0 then
    local top = {}
    for page, n in pairs(pcHist) do top[#top + 1] = { page, n } end
    table.sort(top, function(a, b) return a[2] > b[2] end)
    local parts = {}
    for i = 1, math.min(8, #top) do parts[#parts + 1] = string.format("%08X x%d", top[i][1], top[i][2]) end
    print(string.format("[p38] f=%d pc=%08X srr0=%08X pages: %s", frames, pc, reg("SRR0") or 0,
      table.concat(parts, " ")))
    pcHist = {}
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p38") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p38") end) end
print("[p38] hook ok=" .. tostring(ok))
