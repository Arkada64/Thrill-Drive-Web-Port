-- probe214: the DSP program that answers the parameter commands, and the bank-2 data words it serves.
--
-- 0x80002DF4 writes 0 to parameter address 0x02480048 and then requires bits 8-11 of the word at
-- 0x02480000 to be nonzero for more than a hundred consecutive reads, yet probe211 sees 0x0FFFF03F there at
-- every frame boundary through the init and only the main loop toggles the 0x400 bit. Either the reply to
-- the 0x0E command differs from the memory dump, or the poll is not on the passing path. The DSP's own
-- program decides the first: it is the code that reads the host's block and writes the answer back, and
-- probe199's dump already showed the mailbox loop at 0x20086-0x20095 and the checksum at 0x20096-0x200A5.
-- This probe prints that program and the bank-2 words around it once the init is done, so the 0x0E/0x0F
-- handlers can be disassembled instead of guessed.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe214.lua > run214.log 2>&1

local dsp = manager.machine.devices[":dsp1"]
local pm = dsp.spaces["program"]
local dm = dsp.spaces["data"]

local frames = 0

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end

emu.register_frame_done(function()
  frames = frames + 1
  if frames ~= 660 then return end

  for addr = 0x20000, 0x2023F do
    local ok, v = pcall(function() return pm:read_u32(addr) end)
    print(string.format("[p214] pm %05X = %s", addr, ok and u32(v) or "(unreadable)"))
  end

  print("[p214] data words:")
  for _, a in ipairs({ 0x02480000, 0x02480004, 0x02480044, 0x02480048, 0x02400000, 0x02000000,
                       0x03400000, 0x03500000, 0x03500002, 0x03500004 }) do
    local ok, v = pcall(function() return dm:read_u32(a) end)
    print(string.format("[p214] dm %08X = %s", a, ok and u32(v) or "(unreadable)"))
  end

  manager.machine:exit()
end)
