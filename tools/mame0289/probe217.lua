-- probe217: which external interrupt the machine takes in the main loop, and what state the CPU exposes.
--
-- probe216 measured MSR = 0x8000 (EE) in the main loop with SRR0 changing every frame, so the machine is
-- taking exceptions that the engine never delivers. The handler at 0x80000500 reads EXISR (mfdcr) and
-- dispatches on three bits: 0x10 -> 0x8000202C (which bumps [[r2+4]+0x30] and calls 0x80006720),
-- 0x04000000 -> 0x800A7E54 and 0x00100000 -> 0x800A7F44. This probe prints the register names the CPU
-- exposes (for EXISR/TSR/PIT) and samples the CG counter and SRR0 so the firing source can be named.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe217.lua > run217.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local prev = {}
local srr0Changes = 0

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end
local function pc() return cpu.state["PC"].value & 0xFFFFFFFF end
local function state(name)
  local ok, item = pcall(function() return cpu.state[name] end)
  if ok and item ~= nil then return item.value & 0xFFFFFFFF end
  return nil
end
local function mem(a) return sp:read_u32(a & 0x7FFFFFFF) & 0xFFFFFFFF end

local function show(tag, v)
  if v ~= prev[tag] then
    print(string.format("[p217] f%d @%08X %s = %s", frames, pc(), tag,
      v == nil and "-" or (type(v) == "number" and u32(v) or tostring(v))))
    prev[tag] = v
  end
end

emu.register_frame_done(function()
  frames = frames + 1

  if frames == 650 then
    print("[p217] cpu.state entries:")
    local n = 0
    for k, v in pairs(cpu.state) do
      local ok, item = pcall(function() return v.value end)
      print(string.format("[p217]   %s = %s", tostring(k), ok and u32(item or 0) or "?"))
      n = n + 1
      if n > 120 then break end
    end
    print("[p217] end of entries: " .. n)
  end

  if frames >= 580 and frames <= 700 then
    show("MSR", state("MSR"))
    show("EXISR", state("EXISR"))
    show("TSR", state("TSR"))
    show("cg counter", mem(0x80250004 + 0x30))
    show("queue head", mem(0x80250004 + 0x100))
    show("queue tail", mem(0x80250004 + 0x104))
    local s = state("SRR0")
    if prev["SRR0"] ~= nil and s ~= prev["SRR0"] then srr0Changes = srr0Changes + 1 end
    prev["SRR0"] = s
  end

  if frames == 700 then
    print("[p217] SRR0 changed on " .. srr0Changes .. " of 120 frames")
    manager.machine:exit()
  end
end)
