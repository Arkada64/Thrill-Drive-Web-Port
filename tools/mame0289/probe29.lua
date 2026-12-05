-- probe29.lua: capture the SHARC program once it exists, and find out what the PowerPC does after
-- the boot.
--
-- probe28 established that the CG side is not dead: dsp1 program space holds 13,488 non-zero words
-- from 0x20000 by frame 700, and the DSP is executing by frame 1000 (PC=0x20815, PCSTK=2). Its
-- write tap on program space counted zero stores, which means either the load bypasses the tap
-- (internal DMA / EPROM boot) or the tap failed to install - so this probe dumps the program to a
-- file instead of trying to watch it arrive.
--
-- The other half is the PowerPC. After the boot it was seen parked in 0x8008A71C, the sound-command
-- queue dispatcher, with no CG-board traffic at all (0 shared reads, 0 shared writes, 7 comm writes
-- from boot only). If the game is doing per-frame work, the PC must leave that loop; if it never
-- does, the machine is idle and the CG board is simply never asked to draw.
--
-- So: sample the PC every 4 frames for 200 frames from frame 800, bucket the samples, and dump the
-- DSP program at frame 1000.
--
-- Runs under: mame -autoboot_script probe29.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 25

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local dsp = mame.devices[":dsp1"]
local prog = dsp.spaces["program"]

local frames = 0
local dumped = false
local samples = 0
local buckets = {}
local order = {}
local dspPcs = {}

local function reg(dev, name)
  local ok, v = pcall(function() return dev.state[name].value end)
  if ok then return v end
  return nil
end

local function bucketName(pc)
  if pc >= 0x8008A71C and pc <= 0x8008A7A0 then return "queue-loop 8008A71C" end
  if pc >= 0x8000A9D4 and pc <= 0x8000AA60 then return "udelay 8000A9D4" end
  if pc >= 0x80000000 and pc < 0x80080000 then
    return string.format("low code %05X", (pc - 0x80000000) & 0xFFFFF000)
  end
  if pc >= 0x80080000 then return string.format("high code %05X", (pc - 0x80000000) & 0xFFFFF000) end
  return string.format("other %08X", pc)
end

local function dumpProgram()
  dumped = true
  local f = io.open("dumps/p29_prog.bin", "wb")
  if not f then print("[p29] could not open dumps/p29_prog.bin") return end
  local written = 0
  for a = 0x20000, 0x2FFFF, 0x1000 do
    local ok, chunk = pcall(function() return prog:read_range(a, a + 0xFFF, 8) end)
    if ok then f:write(chunk); written = written + 0x1000 end
  end
  f:close()
  print(string.format("[p29] dumps/p29_prog.bin written (%d bytes)", written))
end

local function tick()
  frames = frames + 1

  local dpc = reg(dsp, "PC")
  if dpc and #dspPcs < 8 then dspPcs[#dspPcs + 1] = string.format("%05X", dpc) end

  if frames >= 800 and frames <= 1000 and frames % 4 == 0 then
    local pc = reg(cpu, "PC") or 0
    samples = samples + 1
    local key = bucketName(pc)
    if not buckets[key] then buckets[key] = 0; order[#order + 1] = key end
    buckets[key] = buckets[key] + 1
  end

  if frames == 1000 and not dumped then
    dumpProgram()
    print(string.format("[p29] ppc samples=%d distinct_area=%d", samples, #order))
    for _, k in ipairs(order) do print(string.format("[p29]   %-22s %d", k, buckets[k])) end
    print(string.format("[p29] ppc MSR=%08X SRR0=%08X SRR1=%08X", reg(cpu, "MSR") or 0, reg(cpu, "SRR0") or 0, reg(cpu, "SRR1") or 0))
    print("[p29] dsp PC samples: " .. table.concat(dspPcs, " "))
    print(string.format("[p29] dsp MODE1=%04X IMASK=%04X", reg(dsp, "MODE1") or 0, reg(dsp, "IMASK") or 0))
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p29") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p29") end) end
print("[p29] hook ok=" .. tostring(ok))
