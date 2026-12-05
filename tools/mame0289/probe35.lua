-- probe35.lua: are interrupts being taken, and what do the handlers look like?
--
-- probe34 leaves the machine spinning in a message-queue dispatcher at 0x8008A71C:
--
--   r31 = [r2+4]                  queue base
--   r3  = [r31+256] head, r0 = [r31+260] tail
--   if head >= tail: return                       (empty - the common case)
--   else: entry = [r31+128 + (head&31)*4]; call 0x800146B4(entry); head++
--
-- and 0 work-RAM stores happen after frame ~600, so the tail is never advanced: nothing enqueues
-- work, ever. That is why there is no 3D display list and also no 2D drawing - the frame loop
-- itself never gets going, so the coin line is never even read (probe33: 0 reads of 0x7D000002).
--
-- The remaining question is what should feed that queue. On this board the per-frame work comes
-- from an interrupt, so this probe measures whether exceptions happen at all and dumps the code
-- they land in. Not a guess about where vectors are: the 403GA places them at 0x00000100+ when
-- MSR[IP]=0, which the observed MSR 0x00008000 implies, and work RAM is mirrored at 0x80000000,
-- so the handlers are at 0x80000100+.
--
-- Outputs: dumps/vec35.bin (0x00000100-0x00001FFF, the vector table and handlers),
--          dumps/rom35.bin (0xFFF00000-0xFFF03FFF then 0xFF000000-0xFF003FFF).
--
-- Runs under: mame -autoboot_script probe35.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 40

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local samples, inVectors = 0, 0
local pcHist = {}
local srr0Seen, srr0Changes = {}, 0
local lastSrr0 = nil
local dumped = false

local function reg(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok then return v end
  return nil
end

local function notePc()
  local pc = reg("PC") or 0
  samples = samples + 1
  if pc >= 0x80000100 and pc < 0x80002000 then inVectors = inVectors + 1 end
  local page = math.floor(pc / 0x1000) * 0x1000
  pcHist[page] = (pcHist[page] or 0) + 1
end

local function noteSrr0()
  local s = reg("SRR0")
  if s == nil then return end
  if lastSrr0 ~= nil and s ~= lastSrr0 then srr0Changes = srr0Changes + 1 end
  lastSrr0 = s
  srr0Seen[s] = (srr0Seen[s] or 0) + 1
end

local function dumpRange(path, ranges)
  local f = assert(io.open(path, "wb"))
  local total = 0
  for _, r in ipairs(ranges) do
    local a, len = r[1], r[2]
    local ok, data = pcall(function() return sp:read_range(a, a + len - 1, 8) end)
    if ok then f:write(data); total = total + len
    else print(string.format("[p35] read failed @%08X: %s", a, tostring(data))) end
  end
  f:close()
  print(string.format("[p35] %s written (%d bytes)", path, total))
end

local function dumpAll()
  dumped = true
  dumpRange("dumps/vec35.bin", { { 0x00000100, 0x1F00 } })
  dumpRange("dumps/rom35.bin", { { 0xFFF00000, 0x4000 }, { 0xFF000000, 0x4000 } })
end

local function report(tag)
  local top = {}
  for page, n in pairs(pcHist) do top[#top + 1] = { page, n } end
  table.sort(top, function(a, b) return a[2] > b[2] end)
  local parts = {}
  for i = 1, math.min(8, #top) do parts[#parts + 1] = string.format("%08X x%d", top[i][1], top[i][2]) end
  print(string.format("[p35] %s f=%d samples=%d inVectors=%d srr0Changes=%d srr0=%08X srr1=%08X msr=%08X",
    tag, frames, samples, inVectors, srr0Changes, reg("SRR0") or 0, reg("SRR1") or 0, reg("MSR") or 0))
  print("[p35] " .. tag .. " pc pages: " .. table.concat(parts, " "))
end

-- Sample as often as MAME will let us; fall back to per-frame if register_periodic is absent.
local periodic = pcall(function()
  emu.register_periodic(function() notePc() end)
end)
print("[p35] periodic sampling=" .. tostring(periodic))

local function tick()
  frames = frames + 1
  notePc()
  noteSrr0()
  if frames % 600 == 0 then report("mark") end
  if frames == 2000 then dumpAll() end
end

local ok = pcall(function() emu.register_frame_done(tick, "p35") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p35") end) end
print("[p35] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    if not dumped then dumpAll() end
    report("stop")
    local s = {}
    for a, n in pairs(srr0Seen) do s[#s + 1] = string.format("%08X x%d", a, n) end
    table.sort(s)
    print("[p35] srr0 values: " .. table.concat(s, " "))
  end)
end)
