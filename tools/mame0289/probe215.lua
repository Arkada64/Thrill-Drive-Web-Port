-- probe215: dump the DSP's program as 48-bit words, so the handlers behind the host's block commands can be
-- disassembled.
--
-- The host talks to the board by writing a command byte to lane 3 and an address/value into the block at
-- 0x78000000 (0x8000614C/0x800061EC), and the reply is whatever the DSP writes back. probe199 dumped
-- 0x20000-0x203FF with `read_u64` (a SHARC instruction is 48 bits; a `read_u32` dump disassembles to
-- nonsense), which is the method repeated here. Written little-endian 8 bytes per word like probe199, so the
-- same reader works; `tools/mame0289/dumps/p199-prog.bin` shows the format.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe215.lua > run215.log 2>&1

local prog = manager.machine.devices[":dsp1"].spaces["program"]

local frame = 0

local function dump()
  local f = assert(io.open("dumps/p215-prog.bin", "wb"))
  for addr = 0x20000, 0x203FF do
    local word = prog:read_u64(addr)
    local bytes = {}
    for i = 0, 7 do
      bytes[#bytes + 1] = string.char(math.floor(word / 2 ^ (8 * i)) % 256)
    end
    f:write(table.concat(bytes))
  end
  f:close()
  print("[p215] wrote dumps/p215-prog.bin")
  for _, a in ipairs({ 0x2003C, 0x20086, 0x2008E, 0x20096 }) do
    print(string.format("[p215] word 0x%05X = 0x%012X", a, prog:read_u64(a)))
  end
end

emu.register_frame_done(function()
  frame = frame + 1
  if frame == 660 then
    local ok, err = pcall(dump)
    if not ok then print("[p215] dump failed: " .. tostring(err)) end
    manager.machine:exit()
  end
end)
