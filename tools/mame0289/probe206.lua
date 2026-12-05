-- probe206: does the board's parameter window behave like the SHARC's own data memory?
--
-- probe205 found that :dsp1 exposes a data space and that 0x03500000 reads 0x0001121A there, the value
-- 0x80003E34 requires; 0x78000000 taps fired not once. This samples the same window across the self-test
-- (which starts after the link test, around frame 533) and dumps it at the end, so the 0x0F writes and
-- the 0x0E read-backs can be seen on the DSP side: the test writes 0xFFFFFFFF to 0x03500004, then a
-- rotating `r28 << 24` to 0x03500004 with `r28` to 0x0350000F for r28 = 0..0xFE, and 0x1121A must stay
-- at 0x03500000 for the first read to pass.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe206.lua > run206.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local dsp = manager.machine.devices[":dsp1"]
local dm = dsp.spaces["data"]

local frames = 0

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end

local function word(addr)
  local ok, v = pcall(function() return dm:read_u32(addr) end)
  if ok then return u32(v) end
  return "????????"
end

local function dump(name)
  local f = assert(io.open(name, "wb"))
  for addr = 0x03500000, 0x035000FF do
    local ok, v = pcall(function() return dm:read_u32(addr) end)
    local value = ok and v or 0
    for i = 0, 3 do
      f:write(string.char(math.floor(value / 2 ^ (8 * i)) % 256))
    end
  end
  f:close()
  print("[p206] wrote " .. name)
end

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 540 and frames <= 610 and frames % 4 == 0 then
    print(string.format("[p206] f%d pc=%08X dm000=%s dm002=%s dm004=%s dm00F=%s dm010=%s dm0FC=%s dm100=%s",
      frames, cpu.state["PC"].value & 0xFFFFFFFF,
      word(0x03500000), word(0x03500002), word(0x03500004), word(0x0350000f),
      word(0x03500010), word(0x035000fc), word(0x03500100)))
  end
  if frames == 545 then dump("dumps/p206-dsp-dm-f545.bin") end
  if frames == 600 then dump("dumps/p206-dsp-dm-f600.bin") end
  if frames == 610 then manager.machine:exit() end
end)
