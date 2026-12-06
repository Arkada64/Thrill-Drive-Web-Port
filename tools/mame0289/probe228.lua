-- probe228.lua: what the dispatcher actually does at runtime.
--
-- The map (boot-handshake.md 67.2) infers the dispatch from the code: handlers end with
-- `I14 = DM(0x00028283, I0)` and `JUMP (M8, I14)`, and the table at 0x28283 holds 512
-- 48-bit words whose bits 39..16 are handler addresses. This probe tries to watch the
-- registers at those sites:
--
--   * an instruction trace of :dsp1 (the one debugger channel that writes a readable file,
--     probe150) over frames 700-730, so every dispatch jump and its resolved target shows
--     as two consecutive PCs;
--   * :dsp1's register file sampled once per frame over frames 690-800 (PC, I0, I14, I15,
--     M8, R14) - a frame boundary is unlikely to land on a dispatch, so this mostly rules
--     sampling in or out rather than catching one;
--   * the dispatch sites themselves, as a list, so the trace can be matched against them.
--
-- What cannot be done on this build: data/program taps on :dsp1 never fire (probe58,
-- probe145/200), and bpset/step do not take effect (probe161), so the register file is
-- only readable at frame boundaries.
local mame = manager.machine
local cpu = mame.devices[":dsp1"]
local frame = 0

local SITES = {
  0x200a7, 0x2011f, 0x20127, 0x2015f, 0x20169, 0x20174, 0x2017f, 0x20187,
  0x2019f, 0x201bb, 0x201da, 0x201e3, 0x201f8, 0x2020e, 0x20219, 0x2023c,
  0x2025f, 0x202a1, 0x202da, 0x20315, 0x20326, 0x20338, 0x20365, 0x203c6,
  0x20523, 0x20538, 0x2078b, 0x20795, 0x2079f, 0x207a9, 0x207b2, 0x207bc,
  0x207cb, 0x207d5, 0x207df, 0x207e9, 0x207f3, 0x2081f, 0x20848,
}

local function reg(n)
  local ok, v = pcall(function() return cpu.state[n].value end)
  if ok and v ~= nil then return v end
  return nil
end

local function u32(v)
  if v == nil then return "?" end
  return string.format("%08X", v & 0xFFFFFFFF)
end

local function sites()
  local t = {}
  for _, a in ipairs(SITES) do t[#t + 1] = string.format("%05X", a) end
  return table.concat(t, " ")
end

print("[p228] dispatch jump sites: " .. sites())

-- -debug starts the machine halted, so it has to be let go before any frame runs.
do
  local dbg = mame.debugger
  if dbg then
    pcall(function() dbg:command("focus :dsp1") end)
    pcall(function() dbg.execution_state = "run" end)
    print("[p228] execution_state=" .. tostring(dbg.execution_state))
  else
    print("[p228] no debugger")
  end
end

local seen = {}
emu.register_frame_done(function()
  frame = frame + 1
  if frame >= 480 and frame <= 620 then
    local pc = reg("PC")
    local key = string.format("%05X", pc or 0)
    seen[key] = (seen[key] or 0) + 1
    if frame % 1 == 0 then
      local hit = ""
      for _, a in ipairs(SITES) do
        if pc == a then hit = " <-- DISPATCH JUMP" break end
      end
      print(string.format("[p228] f%d PC=%s I0=%s I14=%s I15=%s M8=%s R14=%s%s",
        frame, u32(pc), u32(reg("I0")), u32(reg("I14")), u32(reg("I15")),
        u32(reg("M8")), u32(reg("R14")), hit))
    end
  end
  if frame == 605 then
    local dbg = mame.debugger
    if not dbg then print("[p228] no debugger") return end
    local ok, err = pcall(function() dbg:command("focus :dsp1") end)
    print("[p228] focus: " .. (ok and "ok" or tostring(err)))
    ok, err = pcall(function() dbg:command("trace dumps/p228-dsp.tr,:dsp1") end)
    print("[p228] trace on: " .. (ok and "ok" or tostring(err)))
  elseif frame == 620 then
    local dbg = mame.debugger
    if dbg then
      local ok, err = pcall(function() dbg:command("trace off,:dsp1") end)
      print("[p228] trace off: " .. (ok and "ok" or tostring(err)))
    end
    local sizes = {}
    for _, f in ipairs({ "I0", "I14", "I15", "M8", "R14", "PC" }) do
      sizes[#sizes + 1] = f .. "=" .. u32(reg(f))
    end
    print("[p228] f730 " .. table.concat(sizes, " "))
  elseif frame == 630 then
    local keys = {}
    for k, v in pairs(seen) do keys[#keys + 1] = k .. "x" .. v end
    table.sort(keys)
    print("[p228] distinct PCs over frames 690-800: " .. #keys)
    print("[p228] " .. table.concat(keys, " "))
    print(string.format("[p228] tracelines %d",
      (function()
        local f = io.open("dumps/p228-dsp.tr", "rb")
        if not f then return -1 end
        local s = f:seek("end"); f:close(); return s
      end)()))
  end
end, "p228")
