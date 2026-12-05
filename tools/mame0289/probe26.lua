-- probe26.lua: dump main RAM at a fixed frame, so it can be compared with the NVRAM image the
-- same run wrote.
--
-- probe.lua's dumps are device-space snapshots (SHARC). The settings oracle needs the PowerPC's
-- 4 MB of work RAM, which `probe.lua` never touched - the existing `dumps/ram.bin` came from a
-- different, earlier run than the `nvram/thrilldgkk/m48t58` image (02:11 vs 14:23), so the two
-- could not be compared: the RAM dump contains neither the settings record nor the unpacked
-- block.
--
-- MAME maps work RAM at 0x00000000-0x003FFFFF (`hornet_map`), while the port addresses the same
-- memory at 0x80000000+offset, which is why `dumps/ram.bin` at base 0x80000000 and this dump at
-- base 0 are the same layout one shift apart.
--
-- Runs under: mame -autoboot_script probe26.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 15

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local dumped = false

local function reg(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok then return v end
  return nil
end

local function dumpRam()
  dumped = true
  local path = "dumps/ram2.bin"
  local f = assert(io.open(path, "wb"))
  local start, len, chunk = 0x00000000, 0x00400000, 0x1000
  local written = 0
  for a = start, start + len - 1, chunk do
    local ok, data = pcall(function() return sp:read_range(a, a + chunk - 1, 8) end)
    if not ok then
      print(string.format("[p26] read failed @%08X: %s", a, tostring(data)))
      break
    end
    f:write(data)
    written = written + chunk
  end
  f:close()
  print(string.format("[p26] %s written (%d bytes) at frame %d, PC=%08X", path, written, frames, reg("PC") or 0))
end

local function tick()
  frames = frames + 1
  if frames == 300 and not dumped then dumpRam() end
end

local ok = pcall(function() emu.register_frame_done(tick, "p26") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p26") end) end
print("[p26] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    if not dumped then dumpRam() end
    print("[p26] stopped after " .. frames .. " frames")
  end)
end)
