-- probe54.lua: what is on the other end of the display list?
--
-- probe53 established the PPC half: the descriptor at [[r2+8]+0] -> +0x18 pointer advances every
-- frame (9 moves by f600, 602 by f4800), and shared RAM 0x78000000-0x7800FFFF is rewritten with
-- per-frame data (00020003 010000C0 010000C0 FE45FE45, then F5D9F5D9, FE67FE67, FCD4FCD4...).
--
-- Static reading says the consumer is not the PPC: no `lis 0x7A00` exists in the image (0 hits),
-- and hornet.cpp gives the Voodoo to the SHARC - `m_voodoo[0]->set_cpu(m_dsp[0])`, with the DSP's
-- map sending 0x2400000-0x27FFFFF through `k033906_device` onto the PCI bus. There is one DSP in
-- this driver's device list, `:dsp1`, so the CG board in use is board 1.
--
-- This probe looks at the far side:
--
--   1. What state the voodoo and dsp devices expose, and whether the values move between frames
--      (a swap counter or FIFO that climbs is direct proof the DSP is issuing commands).
--   2. A DSP PC histogram: is the firmware running the same drawing loop every frame?
--   3. The contents of the display list at a fixed offset across frames, to see whether the host
--      is rewriting geometry rather than repeating one list.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60
--                                        -autoboot_script probe54.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local dsp = mame.devices[":dsp1"]
local voo = mame.devices[":voodoo0"]

local frames = 0
local function pcOf(dev)
  local ok, e = pcall(function() return dev.state["PC"] end)
  if not ok or e == nil then return nil end
  local ok2, v = pcall(function() return e.value end)
  if ok2 and type(v) == "number" then return v end
  return nil
end

local function rd32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return nil
end

local function hex(v) return v and string.format("%08X", v) or "?" end

-- 1. device state inventories --------------------------------------------------------------
local function inventory(tag, dev)
  if not dev then print("[p54] " .. tag .. ": absent") return {} end
  local names = {}
  local ok = pcall(function() for k in pairs(dev.state) do names[#names + 1] = k end end)
  table.sort(names)
  print("[p54] " .. tag .. " state(" .. #names .. "): " .. table.concat(names, " "))
  return names
end

local vooNames = inventory("voodoo0", voo)
local dspNames = inventory("dsp1", dsp)

local function snapshot(tag, dev, names)
  if not dev then return end
  local parts = {}
  for _, n in ipairs(names) do
    local ok, e = pcall(function() return dev.state[n] end)
    if ok and e then
      local ok2, v = pcall(function() return e.value end)
      if ok2 and type(v) == "number" then parts[#parts + 1] = n .. "=" .. string.format("%X", v) end
    end
  end
  print("[p54] " .. tag .. ": " .. table.concat(parts, " "))
end

-- 2. DSP PC histogram ----------------------------------------------------------------------
local dspPages = {}
-- The DSP's map puts 0x2400000-0x27FFFFF on the K033906 PCI bridge (`sharc_map` in hornet.cpp), and the
-- address registers are the only window onto where its program points. I0/I4/I6/I7 sampled inside
-- that range is direct evidence of the command stream heading for the Voodoo.
local pciHits, pciSamples = 0, 0
local regHits = { I0 = 0, I4 = 0, I6 = 0, I7 = 0, I1 = 0 }
local function dspPc() return pcOf(dsp) end
pcall(function()
  emu.register_periodic(function()
    local p = dspPc()
    if p then
      local page = string.format("%06X", p & 0xFFFFF000)
      dspPages[page] = (dspPages[page] or 0) + 1
    end
    pciSamples = pciSamples + 1
    for _, n in ipairs({ "I0", "I4", "I6", "I7", "I1" }) do
      local v = nil
      local ok, e = pcall(function() return dsp.state[n].value end)
      if ok and type(e) == "number" then v = e end
      if v and v >= 0x2400000 and v <= 0x27FFFFF then
        pciHits = pciHits + 1
        regHits[n] = regHits[n] + 1
      end
    end
  end)
end)

-- 3. list contents over time --------------------------------------------------------------
local listAt20 = {}
local ptrTrace = {}

local function sampleList()
  local a = 0x78000020
  local w = rd32(a)
  listAt20[hex(w)] = (listAt20[hex(w)] or 0) + 1
  local r2 = nil
  local ok, e = pcall(function() return cpu.state["R2"].value end)
  if ok and type(e) == "number" then r2 = e end
  if r2 then
    local desc = rd32(r2 + 8)
    local ptr = desc and rd32(desc) and rd32(rd32(desc) + 0x18) or nil
    if ptr then ptrTrace[ptr] = (ptrTrace[ptr] or 0) + 1 end
  end
end

local printed = {}
local function tick()
  frames = frames + 1
  if frames % 10 == 0 then sampleList() end
  if frames == 600 then
    snapshot("voodoo-f600", voo, vooNames)
    snapshot("dsp-f600", dsp, dspNames)
  elseif frames == 2400 then
    snapshot("voodoo-f2400", voo, vooNames)
    snapshot("dsp-f2400", dsp, dspNames)
  elseif frames == 3000 then
    snapshot("voodoo-f3600", voo, vooNames)
    snapshot("dsp-f3600", dsp, dspNames)
    local keys = {}
    for k in pairs(dspPages) do keys[#keys + 1] = k end
    table.sort(keys, function(a, b) return dspPages[a] > dspPages[b] end)
    print("[p54] dsp pc pages sampled=" .. #keys)
    for i = 1, math.min(#keys, 12) do
      print(string.format("[p54] dsp page %s x%d", keys[i], dspPages[keys[i]]))
    end
    local lk = {}
    for k in pairs(listAt20) do lk[#lk + 1] = k end
    print("[p54] distinct words at 78000020: " .. #lk .. " -> " .. table.concat(lk, " ", 1, math.min(#lk, 12)))
    local pk = {}
    for k in pairs(ptrTrace) do pk[#pk + 1] = k end
    table.sort(pk)
    print("[p54] distinct list pointers: " .. #pk)
    print(string.format("[p54] dsp address registers in PCI window 0x2400000-0x27FFFFF: %d of %d samples (I0=%d I4=%d I6=%d I7=%d I1=%d)",
      pciHits, pciSamples * 5, regHits.I0, regHits.I4, regHits.I6, regHits.I7, regHits.I1))
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p54") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p54") end) end
print("[p54] hook ok=" .. tostring(hooked))
