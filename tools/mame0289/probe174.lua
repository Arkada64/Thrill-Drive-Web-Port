-- probe174: when does the ROM-board status port at 0x7D030000 stop reading FFFF?
--
-- probe167/168 sampled 0x7D030000 only within the first 400 frames and saw FFFF, but probe173
-- found the machine reading 08FF there late in the boot (and passing the board check with it).
-- This samples the port over the whole boot and prints every value change, so the engine can
-- model the port from measurement instead of a constant.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 130 \
--     -autoboot_script probe174.lua > run174.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function get(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok and v ~= nil then return v end
  return nil
end
local function hx(v) if v == nil then return "nil" end return string.format("%08X", v & 0xFFFFFFFF) end

local last = nil
local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  local v = sp:read_u16(0x7D030000)
  if v ~= last then
    print(string.format("[p174] f%d 0x7D030000=%04X 0x7D030008=%04X pc=%s tbl=%s lr=%s",
      frames, v, sp:read_u16(0x7D030008), hx(get("PC")), hx(get("TBL")), hx(get("LR"))))
    last = v
  end
  if frames >= 4000 then
    print(string.format("[p174] done f%d final=%04X", frames, last or 0))
    manager.machine:exit()
  end
end)
