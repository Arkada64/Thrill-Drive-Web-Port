-- probe166: what does the prgrom window actually contain?
--
-- The boot's ROM self-test sums 0x7E000000..0x7E400000 and 0x7F000000..0x7F200000, then compares
-- those sums with 0x7F1FFFDA (read through 0xFF1FFFDA, the same address with the top bit set). The
-- engine has no model for that window, so the sums come back zero and the boot takes its fatal
-- path at 0x800A9C70. This probe reads the window so the mapping can be stated from the machine
-- rather than guessed from the files.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 3 \
--     -autoboot_script probe166.lua > run166.log 2>&1

local sp = manager.machine.devices[":maincpu"].spaces["program"]

local function dump(name, addr, n)
  local parts = {}
  for i = 0, n - 1 do
    local ok, v = pcall(function() return sp:read_u8(addr + i) end)
    parts[#parts + 1] = ok and string.format("%02x", v) or "??"
  end
  print(string.format("[p166] %s @%08x: %s", name, addr, table.concat(parts, " ")))
end

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames ~= 120 then return end
  dump("7E000000", 0x7E000000, 32)
  dump("7E200000", 0x7E200000, 32)
  dump("7F000000", 0x7F000000, 32)
  dump("7F1FFFD0", 0x7F1FFFD0, 32)
  local ok, v = pcall(function() return sp:read_u16(0x7F1FFFDA) end)
  print(string.format("[p166] u16 @7F1FFFDA = %s", ok and string.format("%04x", v) or "err"))
  local ok2, v2 = pcall(function() return sp:read_u32(0x7F000000) end)
  print(string.format("[p166] u32 @7F000000 = %s", ok2 and string.format("%08x", v2) or "err"))
  print(string.format("[p166] done at frame %d", frames))
  manager.machine:exit()
end)
