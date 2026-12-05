-- probe53.lua: does the per-frame path that feeds the CG board actually run, and what drives it?
--
-- Static reading says the PowerPC never touches the Voodoo: no `lis 0x7A00` exists anywhere in the
-- 4 MB image (0 hits), while there are 31 `lis 0x7800` sites for the CG shared RAM. hornet.cpp
-- matches that: `m_voodoo[0]->set_cpu(m_dsp[0])` makes the SHARC the PCI bus master and the PPC only
-- ever sees `vblank_callback -> IRQ0`.
--
-- The frame chain on the PPC side is then 0x80000500 (EXISR dispatcher) -> 0x8000202C (EXT0 = the
-- Voodoo vblank) -> 0x80006720 (CG control), the 0x800090A8/0x80009050/0x80008F78 display-list
-- helpers, and a two-byte command written through the descriptor at [r2+8] into shared RAM.
--
-- This probe checks that chain by sampling PCs at sub-frame rate (the taps on this driver are not
-- trustworthy, but `cpu.state["PC"]` is) and by reading the descriptor and the shared RAM, which is
-- content rather than traffic:
--
--   1. Which devices exist, so the DSP and the PCI device can be named.
--   2. A PC histogram, and hits inside each stage of the chain.
--   3. The display-list pointer at [[r2+8]+0]+0x18, sampled per frame: advancing means the ISR is
--      building lists every frame.
--   4. The DSP's own PC, if it is exposed, to show it is executing rather than parked.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 90
--                                        -autoboot_script probe53.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local samples = 0
local pages = {}
local stages = {
  ["dispatcher 0x80000500"] = { lo = 0x80000500, hi = 0x8000050F, hits = 0 },
  ["vblank isr 0x8000202C"] = { lo = 0x8000202C, hi = 0x800020FF, hits = 0 },
  ["cg control 0x80006720"] = { lo = 0x80006720, hi = 0x8000675F, hits = 0 },
  ["list helpers 0x80008F78"] = { lo = 0x80008F78, hi = 0x800090FF, hits = 0 },
  ["list build 0x800090A8"] = { lo = 0x800090A8, hi = 0x800090AB, hits = 0 },
  ["per-frame 0x80004E068"] = { lo = 0x80004E068, hi = 0x80004E0A7, hits = 0 },
  ["idle 0x8008A71C"] = { lo = 0x8008A71C, hi = 0x8008A79F, hits = 0 },
}
local ptrValues = {}
local sharedSamples = {}
local first = {}

local function stateOf(dev, name)
  local ok, entry = pcall(function() return dev.state[name] end)
  if not ok or entry == nil then return nil end
  local ok2, v = pcall(function() return entry.value end)
  if ok2 and type(v) == "number" then return v end
  return nil
end

local function pc() return stateOf(cpu, "PC") or 0xFFFFFFFF end

local function rd32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return nil
end

local function note(key, text)
  if not first[key] then
    first[key] = text
    print("[p53] first " .. key .. ": " .. text)
  end
end

-- 1. devices -------------------------------------------------------------------------------
local tags = {}
for tag in pairs(mame.devices) do tags[#tags + 1] = tag end
table.sort(tags)
print("[p53] devices(" .. #tags .. "): " .. table.concat(tags, " "))

local dsp = mame.devices[":dsp0"] or mame.devices[":dsp:0"] or nil
print("[p53] dsp device: " .. tostring(dsp ~= nil))

-- 2. PC sampling ---------------------------------------------------------------------------
pcall(function()
  emu.register_periodic(function()
    samples = samples + 1
    local p = pc()
    local page = string.format("%08X", p & 0xFFFFF000)
    pages[page] = (pages[page] or 0) + 1
    for _, s in pairs(stages) do
      if p >= s.lo and p <= s.hi then s.hits = s.hits + 1 end
    end
  end)
end)

-- 3. the display-list descriptor and the list itself ---------------------------------------
local lastPtr, moves = nil, 0
local function sampleList(tag)
  local r2 = stateOf(cpu, "R2")
  if not r2 then return end
  local pStruct = rd32(r2 + 8)
  local desc = pStruct and rd32(pStruct) or nil
  local ptrLocal = desc and rd32(desc + 0x18) or nil
  if ptrLocal then
    if lastPtr and ptrLocal ~= lastPtr then moves = moves + 1 end
    lastPtr = ptrLocal
    ptrValues[ptrLocal] = (ptrValues[ptrLocal] or 0) + 1
  end
  local head = {}
  for i = 0, 3 do
    local v = rd32(0x78000000 + i * 4)
    head[#head + 1] = v and string.format("%08X", v) or "?"
  end
  local key = table.concat(head, " ")
  sharedSamples[key] = (sharedSamples[key] or 0) + 1
  if tag then
    print(string.format("[p53] %s f=%d desc=%s listPtr=%s moves=%d shared[0..3]=%s",
      tag, frames, desc and string.format("%08X", desc) or "?",
      ptrLocal and string.format("%08X", ptrLocal) or "?", moves, key))
  end
end

local function tick()
  frames = frames + 1
  if frames % 5 == 0 then sampleList(nil) end
  if dsp then
    local dpc = stateOf(dsp, "PC")
    if dpc then note("dsp-pc", string.format("f%d dspPC=%08X", frames, dpc)) end
  end
  if frames % 600 == 0 then
    print(string.format("[p53] mark f=%d pc=%08X samples=%d listMoves=%d", frames, pc(), samples, moves))
    sampleList("mark")
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p53") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p53") end) end
print("[p53] hook ok=" .. tostring(hooked))

pcall(function()
  emu.register_stop(function()
    print("[p53] stop f=" .. frames .. " samples=" .. samples .. " listMoves=" .. moves)
    for name, s in pairs(stages) do
      print(string.format("[p53] stage %-26s hits=%d", name, s.hits))
    end
    local keys = {}
    for k in pairs(pages) do keys[#keys + 1] = k end
    table.sort(keys, function(a, b) return pages[a] > pages[b] end)
    for i = 1, math.min(#keys, 12) do
      print(string.format("[p53] page %s sampled %d", keys[i], pages[keys[i]]))
    end
    local pkeys = {}
    for k in pairs(ptrValues) do pkeys[#pkeys + 1] = k end
    table.sort(pkeys)
    print("[p53] distinct list pointers: " .. #pkeys)
    for i = 1, math.min(#pkeys, 12) do
      print(string.format("[p53]   ptr %08X seen %d", pkeys[i], ptrValues[pkeys[i]]))
    end
    local skeys = {}
    for k in pairs(sharedSamples) do skeys[#skeys + 1] = k end
    table.sort(skeys, function(a, b) return sharedSamples[a] > sharedSamples[b] end)
    for i = 1, math.min(#skeys, 6) do
      print(string.format("[p53] shared[0..3] %s x%d", skeys[i], sharedSamples[skeys[i]]))
    end
    local fkeys = {}
    for k in pairs(first) do fkeys[#fkeys + 1] = k end
    table.sort(fkeys)
    for _, k in ipairs(fkeys) do print("[p53] first " .. k .. ": " .. first[k]) end
  end)
end)
