-- probe196: do lane 0, lane 3 or the shadow ever get written, across the whole run?
--
-- probe195's window ended at frame 600, which is before the CG loader's lane-0 stores at
-- 0x800063D4/0x800063E8 are due, so its "the host never writes lane 3" could have been a truncated
-- window. This keeps the same taps for 3000 frames - well past the main loop, which probe178 puts at
-- frame 597 - and counts every hit per lane and per PC instead of capping the log, so the answer rests
-- on the whole run. The shadow tap is expected to stay silent whether or not the CPU writes it: RAM
-- taps do not fire on this board (probe193), so it is a control, not evidence.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe196.lua > run196.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local perLane = { [0] = 0, [1] = 0, [2] = 0, [3] = 0 }
local byPc = {}
local shadowWrites = 0
local shadowByPc = {}
local lastLane3 = nil

local function note(tbl, key, data)
  local k = string.format("%08X/%02X", key, data & 0xFF)
  tbl[k] = (tbl[k] or 0) + 1
end

pcall(function()
  sp:install_write_tap(0x780C0000, 0x780C0003, "p196c", function(offset, data, mask)
    local off = offset & 3
    perLane[off] = perLane[off] + 1
    note(byPc, cpu.state["PC"].value & 0xFFFFFFFF, data)
    if off == 3 then
      print(string.format("[p196] lane3 write f%d pc=%08X data=%08X mask=%08X",
        frames, cpu.state["PC"].value & 0xFFFFFFFF, data, mask & 0xFFFFFFFF))
    end
    return data
  end)
end)
pcall(function()
  sp:install_write_tap(0x80250330, 0x80250333, "p196s", function(offset, data, mask)
    shadowWrites = shadowWrites + 1
    note(shadowByPc, cpu.state["PC"].value & 0xFFFFFFFF, data)
    return data
  end)
end)

local function report(tag)
  local lanes = string.format("lane0=%d lane1=%d lane2=%d lane3=%d shadow=%d",
    perLane[0], perLane[1], perLane[2], perLane[3], shadowWrites)
  print(string.format("[p196] %s f%d %s", tag, frames, lanes))
  local ks = {}
  for k in pairs(byPc) do ks[#ks + 1] = k end
  table.sort(ks)
  for _, k in ipairs(ks) do
    print(string.format("[p196] %s comm %s x%d", tag, k, byPc[k]))
  end
  local ss = {}
  for k in pairs(shadowByPc) do ss[#ss + 1] = k end
  table.sort(ss)
  for _, k in ipairs(ss) do
    print(string.format("[p196] %s shadow %s x%d", tag, k, shadowByPc[k]))
  end
end

emu.register_frame_done(function()
  frames = frames + 1
  -- Track lane 3's value so the log shows the register is still live when the counters say nothing
  -- writes it.
  local l3 = sp:read_u8(0x780C0003)
  if l3 ~= lastLane3 then
    if frames > 560 and frames <= 620 then
      print(string.format("[p196] lane3 value f%d %02X -> %02X", frames,
        lastLane3 == nil and 0 or lastLane3, l3))
    end
    lastLane3 = l3
  end
  if frames == 600 or frames == 1200 or frames == 2000 then report("so far") end
  if frames == 3000 then
    report("final")
    print(string.format("[p196] done pc=%08X", cpu.state["PC"].value & 0xFFFFFFFF))
    manager.machine:exit()
  end
end)
