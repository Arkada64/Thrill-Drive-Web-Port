-- probe164: the operands the boot passes to the memory-test filler at 0x80004AD0.
--
-- The engine's run of the measured boot chain stalls inside 0x80004AD0, the word filler that
-- `tools/ghidra/boot-handshake.md` §21.2 describes: it draws from the PRNG at 0x8000232C and
-- stores `value ^ r6` at a destination that walks up from r3. Its count is r4, and r5 is the PRNG
-- state word. This probe reads the call's entry state inside an instruction-fetch tap, so the
-- operands are the machine's own and not a guess from the disassembly:
--
--   r3  destination (first stored word)
--   r4  count of words
--   r5  PRNG state pointer
--   r6  xor mask
--   r7  stride in words (r28 in 0x80004AD0 = r7 * 4)
--   lr  the call site
--
-- Fetches are cheap and the tap never touches program space, which is the part that faulted in
-- probe163; the register read itself still segfaults MAME 0.289 shortly afterwards, so every
-- entry is printed the moment it is seen and the crash is expected and harmless.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 30 \
--     -autoboot_script probe164.lua > run164.log 2>&1

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local ENTRY = 0x80004AD0
local printed = 0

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
  if printed >= 8 then return end
  local pc = reg("pc")
  if not pc or (pc & 0xFFFFFFFF) ~= ENTRY then return end
  printed = printed + 1
  print(string.format(
    "[p164] entry %d lr=%s r3=%s r4=%s r5=%s r6=%s r7=%s r8=%s r9=%s",
    printed, hex(reg("lr")), hex(reg("r3")), hex(reg("r4")), hex(reg("r5")),
    hex(reg("r6")), hex(reg("r7")), hex(reg("r8")), hex(reg("r9"))))
end
pcall(function() sp:install_read_tap(0x00004AD0, 0x00004ADF, "p164f", fetchTap) end)

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 60 == 0 then
    -- A frame-level sample of the PRNG state word and one word of the tile RAM is not available
    -- from a frame notifier (registers need a tap, and tile RAM is device state), so this only
    -- reports progress through the boot.
    print(string.format("[p164] f%d filler entries seen so far=%d", frames, printed))
  end
  if frames >= 900 then
    print(string.format("[p164] done entries=%d", printed))
    manager.machine:exit()
  end
end, "probe164")
