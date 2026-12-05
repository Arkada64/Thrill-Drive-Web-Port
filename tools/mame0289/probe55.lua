-- probe55.lua: does the EXT0 handler run once per vblank, and is it the frame path?
--
-- 0x8000202C stores `[r31+0x30] + 1` on entry, where r31 = [r2+4] = 0x80250004. If the handler is
-- the vblank ISR, that word should climb one per frame, and the display-list pointer probe53 saw
-- advancing should climb with it. Anything else (a slower tick, or none) falsifies the chain.
--
-- Also counts PC samples inside each stage of 0x80000500 (EXISR dispatcher) -> 0x8000202C ->
-- 0x80006720 / 0x800090A8 / 0x80009050 / 0x80008F78. Sampling is one PC per frame, so counts are
-- low; a nonzero count in the ISR body is still proof of execution, and the counter at 0x80250034
-- gives the exact rate.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60
--                                        -autoboot_script probe55.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local stages = {
  ["dispatcher 80000500"] = { lo = 0x80000500, hi = 0x8000050F, hits = 0 },
  ["vblank isr 8000202C"] = { lo = 0x8000202C, hi = 0x800020FF, hits = 0 },
  ["cg control 80006720"] = { lo = 0x80006720, hi = 0x8000675F, hits = 0 },
  ["list helpers 80008F78"] = { lo = 0x80008F78, hi = 0x800090FF, hits = 0 },
  ["per-frame 80004E068"] = { lo = 0x80004E068, hi = 0x80004E0A7, hits = 0 },
  ["idle 8008A71C"] = { lo = 0x8008A71C, hi = 0x8008A79F, hits = 0 },
  ["boot poll 800022B0"] = { lo = 0x800022A0, hi = 0x800022BF, hits = 0 },
}
local pages = {}
local function pc()
  local ok, e = pcall(function() return cpu.state["PC"].value end)
  if ok and type(e) == "number" then return e end
  return 0xFFFFFFFF
end
local function rd32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return nil
end

pcall(function()
  emu.register_periodic(function()
    local p = pc()
    local page = string.format("%08X", p & 0xFFFFF000)
    pages[page] = (pages[page] or 0) + 1
    for _, s in pairs(stages) do
      if p >= s.lo and p <= s.hi then s.hits = s.hits + 1 end
    end
  end)
end)

local traces = {}
local function sample()
  return {
    f = frames,
    tick = rd32(0x80250034),
    tick2 = rd32(0x80250006),
    state = rd32(0x80250004),
    ptr = (function()
      local ok, r2 = pcall(function() return cpu.state["R2"].value end)
      if not ok or type(r2) ~= "number" then return nil end
      local desc = rd32(r2 + 8)
      if not desc then return nil end
      local d0 = rd32(desc)
      if not d0 then return nil end
      return rd32(d0 + 0x18)
    end)(),
  }
end

local function tick()
  frames = frames + 1
  if frames % 60 == 0 then
    local s = sample()
    traces[#traces + 1] = s
    print(string.format("[p55] f=%d tick=0x%08X globalState=0x%08X ptr=%s",
      s.f, s.tick or 0, s.state or 0, s.ptr and string.format("%08X", s.ptr) or "?"))
  end
  if frames == 3300 then
    print("[p55] --- stage report at f=" .. frames .. " ---")
    local names = {}
    for n in pairs(stages) do names[#names + 1] = n end
    table.sort(names)
    for _, n in ipairs(names) do
      print(string.format("[p55] stage %-24s hits=%d", n, stages[n].hits))
    end
    local keys = {}
    for k in pairs(pages) do keys[#keys + 1] = k end
    table.sort(keys, function(a, b) return pages[a] > pages[b] end)
    for i = 1, math.min(#keys, 10) do
      print(string.format("[p55] page %s x%d", keys[i], pages[keys[i]]))
    end
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p55") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p55") end) end
print("[p55] hook ok=" .. tostring(hooked))
