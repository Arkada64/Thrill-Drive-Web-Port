-- probe199: dump the SHARC program word by word (probe136's method) at the frame where it drives
-- comm byte 3, so the store can be read rather than guessed. probe198 established that the DSP is
-- executing at 0x2008F (byte 3 = 0x82) and then idles at 0x2003C (byte 3 toggling 0x80/0x00).
local prog = manager.machine.devices[":dsp1"].spaces["program"]

local frame = 0
local function dump()
  local f = assert(io.open("dumps/p199-prog.bin", "wb"))
  for addr = 0x20000, 0x203FF do
    local word = prog:read_u64(addr)
    local bytes = {}
    for i = 0, 7 do
      bytes[#bytes + 1] = string.char(math.floor(word / 2 ^ (8 * i)) % 256)
    end
    f:write(table.concat(bytes))
  end
  f:close()
  print("[p199] wrote dumps/p199-prog.bin")
  for _, a in ipairs({0x2003C, 0x2008F}) do
    print(string.format("[p199] word 0x%05X = 0x%012X", a, prog:read_u64(a)))
  end
end

emu.register_frame_done(function()
  frame = frame + 1
  if frame == 490 then
    local ok, err = pcall(dump)
    if not ok then print("[p199] dump failed: " .. tostring(err)) end
  end
  if frame == 495 then manager.machine:exit() end
end)
