-- probe136.lua: dump the SHARC program around the Voodoo video-register writer so it can be
-- disassembled offline with MAME's own unidasm (-arch sharc).
--
-- MAME's logerror names the writer - error.log, with -log:
--   [:voodoo0] ':dsp1' (02028C): Unexpected write to register vRetrace[1.81] = 00000000
--   [:voodoo0] ':dsp1' (02028C): Unimplemented write to register maxRgbDelta[1.8C] = 00000000
--   [:voodoo0] hSync=39-603, bp=42, vis=512  vSync=6-422, bp=27, vis=384
--   [:voodoo0] Horiz: 42-553 (644 total)  Vert: 27-410 (428 total) -- Medium resolution, 58.411215 Hz
-- The same PC writing two different registers means a table-replay loop. Direct write taps cannot see
-- those stores: the Voodoo window is a submapped device map and shadows taps (two sweeps caught zero
-- writes while the DSP was demonstrably writing), and a data-space sweep aborts MAME on the unimplemented
-- IOP registers, so the program image is the usable route.
--
-- Writes dumps/p136-sharc-20200.bin: 0x100 instructions from 0x020200, 8 bytes little-endian each
-- (the 48-bit word in the low half). Read at frame 520, after the writes at ~513.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 14
--                                        -autoboot_script probe136.lua

local mame = manager.machine
local prog = mame.devices[":dsp1"].spaces["program"]

local frame = 0
local function dump()
  local first, last = 0x000000, 0x030000
  local fd = assert(io.open("dumps/p136-sharc-code.bin", "wb"))
  for addr = first, last - 1 do
    local word = prog:read_u64(addr)
    local bytes = {}
    for i = 0, 7 do
      bytes[#bytes + 1] = string.char(math.floor(word / 2 ^ (8 * i)) % 256)
    end
    fd:write(table.concat(bytes))
  end
  fd:close()
  print(string.format("[p136] wrote %d instructions from 0x%06x", last - first, first))
  for addr = 0x020286, 0x020296 do
    print(string.format("[p136]   pc=0x%06x word=0x%012X", addr, prog:read_u64(addr)))
  end
  print("[p136] done")
end

local function tick()
  frame = frame + 1
  if frame == 513 then
    local ok, err = pcall(dump)
    if not ok then print("[p136] dump failed: " .. tostring(err)) end
  end
end

emu.register_frame_done(tick, "p136")
