-- probe167: what does the ROM-board ID port at 0x7D030000 return?
--
-- The boot's board check (`lbz 0x7D030000` / `lbz 0x7D030001`, 0x800A8A9C) turns the two bytes into
-- per-socket pass/fail flags; the engine's bus serves that address out of the Timekeeper window and
-- answers 0, so the check records error 0x21 and the boot halts at 0x800A9C70.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 3 \
--     -autoboot_script probe167.lua > run167.log 2>&1

local sp = manager.machine.devices[":maincpu"].spaces["program"]

local function dump(name, addr, n)
  local parts = {}
  for i = 0, n - 1 do
    local ok, v = pcall(function() return sp:read_u8(addr + i) end)
    parts[#parts + 1] = ok and string.format("%02x", v) or "??"
  end
  print(string.format("[p167] %s @%08x: %s", name, addr, table.concat(parts, " ")))
end

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames ~= 120 then return end
  dump("7D000000", 0x7D000000, 16)
  dump("7D010000", 0x7D010000, 16)
  dump("7D020000", 0x7D020000, 16)
  dump("7D030000", 0x7D030000, 16)
  dump("7D031000", 0x7D031000, 16)
  print(string.format("[p167] done at frame %d", frames))
  manager.machine:exit()
end)
