-- probe186: does the machine enter 0x800A8484 at all, and does its table loop fail?
--
-- probe183 saw only the firmware upload's writes to 0x7D050000-0x7D05001F, so the machine either
-- never calls the register self-test or returns from it before the write loop. Code fetches are
-- tappable on this board (probe180), so this counts executions of the routine's entry, its store
-- instruction and both mismatch sites.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe186.lua > run185.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local sites = {
  [0x800A8740] = "xfer", [0x800A8978] = "group", [0x800A89BC] = "call2", [0x800A9DF0] = "selftest",
}
local hits, shown = {}, {}
for a in pairs(sites) do hits[a] = 0; shown[a] = 0 end
for a, name in pairs(sites) do
  local function tap(offset, data, mask)
    hits[a] = hits[a] + 1
    if hits[a] <= 3 then
      print(string.format("[p185] %s 0x%08X hit#%d pc=%08X lr=%08X r3=%08X r31=%08X",
        name, a, hits[a], cpu.state["PC"].value & 0xFFFFFFFF, cpu.state["LR"].value & 0xFFFFFFFF,
        cpu.state["R3"].value & 0xFFFFFFFF, cpu.state["R31"].value & 0xFFFFFFFF))
    end
    return data
  end
  pcall(function() sp:install_read_tap(a, a + 3, "p185_" .. name, tap) end)
end

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 100 == 0 then
    print(string.format("[p185] f%d t%d groups=%d c2=%d st=%d pc=%08X", frames,
      hits[0x800A8740], hits[0x800A8978], hits[0x800A89BC], hits[0x800A9DF0],
      cpu.state["PC"].value & 0xFFFFFFFF))
  end
  if frames >= 800 then
    print(string.format("[p185] done t%d groups=%d c2=%d st=%d",
      hits[0x800A8484], hits[0x800A84D4], hits[0x800A857C], hits[0x800A85B0]))
    manager.machine:exit()
  end
end)
