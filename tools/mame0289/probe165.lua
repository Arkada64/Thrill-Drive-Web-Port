-- probe165: does the boot reach the display-list flush at 0x80053E08, and with what count?
--
-- The engine's chain runs the RAM-test fills, then the console print, and then sits in the flush at
-- 0x80053E08: r22 counts down once per encoded character inside the run-length inner loop and steps
-- over zero (0x4000 -> 0x316A -> 0xFFFFC8DA), so it never equals zero and the `bne cr4` never
-- releases. If MAME enters the same routine during boot, the engine diverges somewhere before it;
-- if MAME does not, the engine has taken a path the machine does not take.
--
-- Only the first fetch of the entry is reported. The 403's instruction cache hides later fetches
-- (probe163 records the same limit), so a miss here is weak evidence, but a hit is decisive.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 30 \
--     -autoboot_script probe165.lua > run165.log 2>&1

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local WATCH = 0x80053E08
local printed = false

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

local function fetchTap(offset, data, mask)
  if printed then return end
  local pc = reg("pc")
  if not pc or (pc & 0xFFFFFFFF) ~= WATCH then return end
  printed = true
  local r3 = reg("r3")
  local count = nil
  if r3 then
    local ok, v = pcall(function() return sp:read_u32((r3 - 0x80000000) & 0x7FFFFFFF) end)
    if ok and type(v) == "number" then count = v end
  end
  print(string.format("[p165] flush entry pc=%s lr=%s r3=%s count=[r3]=%s",
    hex(pc), hex(reg("lr")), hex(r3), hex(count)))
end
pcall(function() sp:install_read_tap(0x00053E08, 0x00053E17, "p165f", fetchTap) end)

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 100 == 0 then
    print(string.format("[p165] f%d flush_entry_seen=%s", frames, tostring(printed)))
  end
  if frames >= 900 then
    print(string.format("[p165] done seen=%s", tostring(printed)))
    manager.machine:exit()
  end
end, "probe165")
