-- probe216: what feeds the main loop's work queue, and what interrupt state the guest runs with.
--
-- The engine now reaches 0x800022B4 and finds the loop idle: 0x8008A71C returns at once because the queue
-- head [r31+0x100] equals the tail [r31+0x104] (r31 = [[r2+4]], r2 = 0x80247AA4), and nothing ever changes
-- them, so it spins 16 instructions per pass. In the machine the queue must be filled from interrupt
-- context, and this probe samples the queue, the MSR the guest runs with and the 4xx exception registers
-- at every frame boundary, printing only changes.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe216.lua > run216.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local prev = {}

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end
local function pc() return cpu.state["PC"].value & 0xFFFFFFFF end

local function state(name)
  local ok, item = pcall(function() return cpu.state[name] end)
  if ok and item ~= nil then return item.value & 0xFFFFFFFF end
  return nil
end

local function mem(addr) return sp:read_u32(addr & 0x7FFFFFFF) & 0xFFFFFFFF end

local function show(tag, v)
  if v ~= prev[tag] then
    print(string.format("[p216] f%d @%08X %s = %s", frames, pc(), tag,
      v == nil and "-" or (type(v) == "number" and u32(v) or tostring(v))))
    prev[tag] = v
  end
end

emu.register_frame_done(function()
  frames = frames + 1
  if frames < 560 or frames > 700 then return end

  show("MSR", state("MSR"))
  show("SRR0", state("SRR0"))
  show("SRR1", state("SRR1"))
  show("SRR2", state("SRR2"))
  show("SRR3", state("SRR3"))
  show("TSR", state("TSR"))
  show("TCR", state("TCR"))
  show("PIT", state("PIT"))

  local r31 = mem(0x80247AA8)
  show("r31", r31)
  if r31 ~= nil then
    show("head", mem(r31 + 0x100))
    show("tail", mem(r31 + 0x104))
    show("entry0", mem(r31 + 0x80))
  end

  if frames == 560 then
    for _, a in ipairs({ 0x80000100, 0x80000200, 0x80000300, 0x80000400, 0x80000500, 0x80000600 }) do
      print(string.format("[p216] vector %08X = %08X", a, mem(a)))
    end
  end

  if frames == 700 then manager.machine:exit() end
end)
