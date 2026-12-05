-- probe163: the full register state at the boot init entry 0x80002184.
--
-- The engine can only run code whose state is measured, and the init containing the `bl
-- 0x800A6F58` at 0x80002210 is entered at 0x80002184. Its first instructions are
--
--   mfspr r0,lr / stmw r30,-8(r1) / stw r0,8(r1) / lwz r31,0(r2) / li r0,0 / stwu r1,-0x40(r1)
--
-- so the state that matters is whatever r2 and r1 hold on arrival, plus every other GPR, CR, LR,
-- CTR and XER, because the engine's runner takes them as its start.
--
-- Two routes, because either may be silent: an instruction-fetch tap on the entry address (the
-- 403 has an instruction cache, so a fetch tap can miss), and a data-read tap on the word the init
-- reads first (0x80002190 `lwz r31,0(r2)`), filtered on the PC being inside the entry sequence.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 25 \
--     -autoboot_script probe163.lua > run163.log 2>&1

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local ENTRY = 0x80002184
local hits, printed = 0, false

-- Registers are tables with a .value in this build (probe107); try the spellings that exist here.
local function reg(name)
  for _, key in ipairs({ name, name:lower(), name:upper() }) do
    local ok, v = pcall(function() return cpu.state[key].value end)
    if ok and type(v) == "number" then return v end
    local ok2, v2 = pcall(function() return cpu.state[key] end)
    if ok2 and type(v2) == "number" then return v2 end
  end
  return nil
end

local function hex(v)
  if v == nil then return "nil" end
  return string.format("%08X", v & 0xFFFFFFFF)
end

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  if ok and type(v) == "number" then return v end
  return nil
end

-- Registers must be read and printed *inside* the tap: deferring the read to the frame notifier
-- loses the state, and MAME 0.289 dies with exit 139 shortly after a fetch tap reads cpu.state, so
-- the print happens immediately and that crash is expected and recorded (run163.log ends with
-- "Segmentation fault" while holding the measurement). No space read is done here: a program-space
-- read inside an instruction-fetch tap is the part that faults first.
local function report(pc, how)
  hits = hits + 1
  if printed then return end
  printed = true

  print(string.format("[p163] %s pc=%s cr=%s lr=%s ctr=%s xer=%s msr=%s",
    how, hex(pc), hex(reg("cr")), hex(reg("lr")), hex(reg("ctr")), hex(reg("xer")), hex(reg("msr"))))

  local parts = {}
  for i = 0, 31 do
    parts[#parts + 1] = string.format("r%d=%s", i, hex(reg("r" .. i)))
  end
  print("[p163] " .. table.concat(parts, " "))
end

-- The entry itself, by instruction fetch.
local function fetchTap(offset, data, mask)
  local pc = reg("pc")
  if pc and (pc & 0xFFFFFFFF) == ENTRY then report(pc, "fetch") end
end
pcall(function() sp:install_read_tap(0x00002180, 0x0000218F, "p163f1", fetchTap) end)

-- The init's first data read: `lwz r31,0(r2)` at 0x80002190, whose target is [r2] = 0x80247AA4.
local function dataTap(offset, data, mask)
  local pc = reg("pc")
  if not pc then return end
  pc = pc & 0xFFFFFFFF
  if pc == 0x80002190 or pc == 0x80002194 then report(pc, "data") end
end
pcall(function() sp:install_read_tap(0x00247AA4, 0x00247AA7, "p163d1", dataTap) end)

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 100 == 0 then
    print(string.format("[p163] f%d hits=%d captured=%s", frames, hits, tostring(printed)))
  end
  if frames >= 700 then
    print(string.format("[p163] done hits=%d captured=%s", hits, tostring(printed)))
    manager.machine:exit()
  end
end, "probe163")
