-- probe126.lua: which fields of the 0x3C records does the CPU actually read?
--
-- The writer never turned up: the watchpoint segfaults (README.md item 7), a write tap sees only
-- sweeps and reports pc=0xFF000750 (item 8, §64), and field-pattern scans leave only struct clears,
-- the segment-ring writer and an input routine (§64). So this goes at the array from the other side.
--
-- First run of this probe read-tapped record 0's angle words (0x803E3FF4 + 0x18, three words) and saw
-- just 18 reads in 1500 frames, from pcs 0xFF00078C/790/814/820/824 - again not code addresses. This
-- version separates the fields, because "the CPU never reads the angles" and "nobody reads the
-- records" are very different answers for where the data comes from:
--
--   A: +0x00 (world x of record 0)      0x803E3FF4
--   B: +0x18 (the six angle halves)     0x803E400C .. 0x803E4017
--   C: +0x38 (the page/flag word)       0x803E402C
--
-- The segment ring at [r2+0x484] (routine 0x800781C4, stride 0x28) is a decoy: it loads the same
-- +0x0C/+0x10/+0x14 and +0x18/+0x1C/+0x20 offsets, but there they are position and velocity.
--
-- Taps go on the unmasked mirror (0x003E3FF4); MAME refuses 0x803E3FF4 with "outside of the global
-- address mask 7fffffff".
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 45
--                                        -autoboot_script probe126.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function reg(name)
  for _, key in ipairs({ name, name:lower(), name:upper() }) do
    local ok, v = pcall(function() return cpu.state[key].value end)
    if ok and type(v) == "number" then return v end
  end
  return -1
end

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return (ok and type(v) == "number") and v or 0
end

local frames = 0
local taps = {
  { key = "A_pos", lo = 0x003E3FF4, hi = 0x003E3FF7 },
  { key = "B_ang", lo = 0x003E400C, hi = 0x003E4017 },
  { key = "C_pag", lo = 0x003E402C, hi = 0x003E402F },
}
for _, t in ipairs(taps) do
  t.n = 0
  t.pcs = {}
  t.order = {}
  t.first = nil
  local ok, err = pcall(function()
    sp:install_read_tap(t.lo, t.hi, "rd" .. t.key, function(offset, mask)
      t.n = t.n + 1
      if t.first == nil then t.first = frames end
      local pc = reg("pc")
      if t.pcs[pc] == nil then
        t.pcs[pc] = 0
        t.order[#t.order + 1] = pc
      end
      t.pcs[pc] = t.pcs[pc] + 1
    end)
  end)
  if not ok then print("[p126] tap " .. t.key .. " failed: " .. tostring(err)) end
end

local function dump()
  print(string.format("[p126] frame=%d record0 x=%08X ang=%08X %08X %08X page=%08X",
    frames, u32(0x803E3FF4), u32(0x803E400C), u32(0x803E4010), u32(0x803E4014), u32(0x803E402C)))
  for _, t in ipairs(taps) do
    print(string.format("[p126] %s reads=%d distinct-pc=%d first-frame=%s",
      t.key, t.n, #t.order, tostring(t.first)))
    local shown = 0
    for _, pc in ipairs(t.order) do
      print(string.format("[p126]   %s pc=%08X n=%d", t.key, pc, t.pcs[pc]))
      shown = shown + 1
      if shown >= 8 then print("[p126]   ..."); break end
    end
  end
end

local function tick()
  frames = frames + 1
  if frames == 1500 then dump() end
end
emu.register_frame_done(tick, "p126")
