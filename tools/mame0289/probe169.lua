-- probe169: what does the board check at 0x800A8A38 actually see?
--
-- The engine runs the handshake at 0x800A8AF0..0x800A8B68 and leaves it with r31 = 0xFFFFFFFF, which
-- makes every socket flag fail and sends the boot to the halt routine at 0x800A9C70. This taps the
-- port the loop polls (0x7D030000) and reports the PC and the loop's own registers at each access, so
-- the machine's exit from that loop is measured instead of inferred.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 20 \
--     -autoboot_script probe169.lua > run169.log 2>&1

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function reg(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok and type(v) == "number" then return v end
  local ok2, v2 = pcall(function() return cpu.state[name] end)
  if ok2 and type(v2) == "number" then return v2 end
  return nil
end
local function h(v) if v == nil then return "nil" end return string.format("%08X", v & 0xFFFFFFFF) end

local hits, shown = 0, 0
local tap
tap = function(offset, data, mask)
  hits = hits + 1
  local pc = reg("pc")
  if hits <= 6 or hits % 200 == 0 then
    print(string.format("[p169] hit %d off=%06X pc=%s lr=%s r26=%s r27=%s r29=%s r31=%s r3=%s",
      hits, offset, h(pc), h(reg("lr")), h(reg("r26")), h(reg("r27")), h(reg("r29")), h(reg("r31")), h(reg("r3"))))
    shown = shown + 1
  end
  return data
end
pcall(function() sp:install_read_tap(0x7D030000, 0x7D030001, "p169a", tap) end)

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 100 == 0 then print(string.format("[p169] f%d hits=%d", frames, hits)) end
  if frames >= 2600 then
    print(string.format("[p169] done hits=%d", hits))
    manager.machine:exit()
  end
end)
