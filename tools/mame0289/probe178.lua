-- probe178: how much of the boot is left after the LAN-board dialogue (0x800A8740)?
--
-- The engine now stalls at the LAN check inside the ROM self-test, so the useful question is how far
-- that check sits from the target 0x800022B4 on the machine's own timeline. This samples PC once per
-- frame and reports the first frame each milestone is seen, plus how many sampled frames fall in the
-- POST block, the init, and the main loop. Frame sampling is coarse: a milestone that is only a few
-- instructions long (0x80002214) can be missed, which is reported as such.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe178.lua > run178.log 2>&1

local cpu = manager.machine.devices[":maincpu"]

local function get(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok and v ~= nil then return v & 0xFFFFFFFF end
  return nil
end

local milestones = {
  { name = "lan_dialogue",  pc = 0x800A8740 },
  { name = "board_check",   pc = 0x800A8A38 },
  { name = "halt_0x20",     pc = 0x800A9C70 },
  { name = "init_return",   pc = 0x80002214 },
  { name = "target",        pc = 0x800022B4 },
}

local first = {}
local counts = { post = 0, init = 0, mainloop = 0, samples = 0 }
local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  local pc = get("PC")
  if not pc then return end
  counts.samples = counts.samples + 1
  for _, m in ipairs(milestones) do
    if pc == m.pc and not first[m.name] then
      first[m.name] = { f = frames, tbl = get("TBL") }
      print(string.format("[p178] first %s at f%d tbl=%08X", m.name, frames, get("TBL") or 0))
    end
  end
  if pc >= 0x800A8000 and pc < 0x800AA000 then counts.post = counts.post + 1
  elseif pc >= 0x80002184 and pc < 0x800022C0 then counts.init = counts.init + 1
  elseif pc >= 0x800022B0 and pc < 0x8008A800 then counts.mainloop = counts.mainloop + 1 end
  if frames >= 3600 then
    print(string.format("[p178] done samples=%d post=%d init=%d mainloop=%d", counts.samples, counts.post, counts.init, counts.mainloop))
    local names = {}
    for k in pairs(first) do names[#names + 1] = k end
    table.sort(names)
    for _, k in ipairs(names) do
      print(string.format("[p178] %s first seen f%d", k, first[k].f))
    end
    manager.machine:exit()
  end
end)
