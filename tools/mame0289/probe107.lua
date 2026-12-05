-- probe107.lua: r1, r15 and r30 at the span loop, captured on a 2D-chip write.
--
-- Kept as the reference for reading registers correctly: lower-case "pc", and only from a tap
-- callback (see README.md and §51 of tools/ghidra/boot-handshake.md).
--
-- probe105 filtered on cpu.state["PC"], which does not exist on this build, so every hit compared
-- 0 and nothing was ever captured - the 0x7400 window does see traffic (20,504 writes by frame 600).
-- This version reads "pc" (and retries the register name in lower case) and captures the loop state
-- from inside its per-iteration call to 0x80051EB4, where r15/r30 still hold the loop's values.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 40
--                                        -autoboot_script probe107.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function reg(name)
  for _, key in ipairs({name, name:lower(), name:upper()}) do
    local ok, v = pcall(function() return cpu.state[key].value end)
    if ok and type(v) == "number" then return v end
  end
  return -1
end
local function u8(a)
  local ok, v = pcall(function() return sp:read_u8(a & 0x7FFFFFFF) end)
  return (ok and type(v) == "number") and v or 0
end
local function hexdump(addr, count)
  local p = {}
  for i = 0, count - 1 do p[#p + 1] = string.format("%02x", u8(addr + i)) end
  return table.concat(p)
end

local frames, captured = 0, false
local hits, passes = 0, 0

pcall(function()
  sp:install_write_tap(0x74000000, 0x7404ffff, "k037122", function(offset, data, mask)
    local pc = reg("pc")
    if pc < 0x8004b220 or pc > 0x80052400 then
      passes = passes + 1
      if passes <= 3 then print(string.format("[p107] pass pc=%08x addr=%08x", pc, offset)) end
      return
    end
    hits = hits + 1
    if captured then return end
    captured = true
    local r1, r15, r30 = reg("r1"), reg("r15"), reg("r30")
    local idx = u8(r15 + 0x17)
    print(string.format("[p107] f=%d pc=%08x r1=%08x r15=%08x r30=%08x r23=%08x r27=%08x r16=%08x r18=%08x r29=%08x idx=%02x",
      frames, pc, r1, r15, r30, reg("r23"), reg("r27"), reg("r16"), reg("r18"), reg("r29"), idx))
    print(string.format("[p107] table@%08x %s", r30, hexdump(r30, 0x1a4)))
    print(string.format("[p107] struct@%08x %s", r15, hexdump(r15, 0x30)))
    print(string.format("[p107] frame@%08x %s", (r1 + 0x40) + idx * 0x0a, hexdump((r1 + 0x40) + idx * 0x0a, 0x60)))
  end)
end)

local function tick()
  frames = frames + 1
  if frames == 300 or frames == 1500 then
    print(string.format("[p107] f=%d hits=%d passes=%d captured=%s", frames, hits, passes, tostring(captured)))
  end
end
emu.register_frame_done(tick, "p107")
