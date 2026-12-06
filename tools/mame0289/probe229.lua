-- probe229: the shared-RAM command packet the dispatcher reads.
--
-- probe228 showed the dispatch index is a packet word: handlers read it from shared RAM via
-- `DM(I4, M1)` with `I4 = 0x00400000` (set at 0x20098 every time the per-frame interrupt
-- re-enters the application). The entry code reads word 0 as the index (0x200A0) and each
-- handler consumes its arguments from the same pointer and ends with its own index word, so
-- the block is a chain: index, arguments, index, arguments...
--
-- This probe reads the block back out of `:dsp1`'s data space while the copy handler 0x207F6
-- is running, so the fields can be checked against what the code does with them:
--
--   0x20098  I4 = 0x00400000          packet pointer, reset every frame
--   0x200A0  R0 = DM(I4, M1)          index of the first handler
--   0x207F9  .. 0x2080B               the 14 words 0x207F6 reads
--   0x2081C  I0 = R14                 R14 is the last word the handler read: next index
--
-- The dumps are taken around I4 as well as around 0x400000, in both 16-bit and 32-bit
-- reads, because which of the two matches the DSP's own word stream is what has to be
-- measured, not assumed:
--
--   dumps/p229-f<frame>.txt   0x400000-0x40007F, the words at I4-0x20..I4+0x20, the
--                             0x407FF0 mailbox and the register file
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe229.lua > run229.log 2>&1

local mame = manager.machine
local dsp = mame.devices[":dsp1"]
local dspace = dsp.spaces["data"]
local frame = 0

local HEAD, AROUND = 0x400000, 0x0040
local MAILBOX = 0x407FF0

local function reg(n)
  local ok, item = pcall(function() return dsp.state[n] end)
  if not ok or item == nil then return nil end
  local ok2, v = pcall(function() return item.value end)
  if ok2 then return v & 0xFFFFFFFF end
  return nil
end

local function u32(v)
  if v == nil then return "?" end
  return string.format("%08X", v)
end

local function r16(a)
  local ok, v = pcall(function() return dspace:read_u16(a) end)
  if ok and type(v) == "number" then return v & 0xFFFF end
  return nil
end

local function r32(a)
  local ok, v = pcall(function() return dspace:read_u32(a) end)
  if ok and type(v) == "number" then return v & 0xFFFFFFFF end
  return nil
end

local REGS = { "PC", "I4", "I0", "I1", "I2", "I14", "R14", "R13", "R12", "R11", "R2", "R0", "M1", "M6", "M7" }

local function regline()
  local t = {}
  for _, n in ipairs(REGS) do t[#t + 1] = n .. "=" .. u32(reg(n)) end
  return table.concat(t, " ")
end

local function head(n)
  local t = {}
  for i = 0, n - 1 do t[#t + 1] = string.format("%04X", r16(HEAD + i) or 0) end
  return table.concat(t, " ")
end

local function mailbox()
  local t = {}
  for i = 0, 5 do t[#t + 1] = string.format("%04X", r16(MAILBOX + i) or 0) end
  return table.concat(t, " ")
end

local function win(f, label, base, len)
  f:write(string.format("# %s u16 0x%06X-0x%06X\n", label, base, base + len - 1))
  for a = base, base + len - 1, 8 do
    local t = {}
    for i = 0, 7 do t[#t + 1] = string.format("%04X", r16(a + i) or 0) end
    f:write(string.format("%06X: %s\n", a, table.concat(t, " ")))
  end
  f:write(string.format("# %s u32 0x%06X-0x%06X\n", label, base, base + len - 1))
  for a = base, base + len - 1, 8 do
    local t = {}
    for i = 0, 7 do t[#t + 1] = string.format("%08X", r32(a + i) or 0) end
    f:write(string.format("%06X: %s\n", a, table.concat(t, " ")))
  end
end

local function dump(path)
  local f = assert(io.open(path, "w"))
  local i4 = reg("I4") or 0
  f:write("# probe229 shared RAM at frame ", frame, "\n")
  f:write("# regs ", regline(), "\n")
  local ok = pcall(win, f, "head", HEAD, 0x80)
  if ok then
    pcall(win, f, "around-I4", i4 - AROUND, 0x80)
  end
  f:write(string.format("# mailbox 0x%06X: %s\n", MAILBOX, mailbox()))
  f:close()
end

local DUMPS = { [609] = true, [610] = true, [611] = true, [612] = true, [613] = true, [614] = true }

emu.register_frame_done(function()
  frame = frame + 1
  if frame >= 590 and frame <= 626 then
    print(string.format("[p229] f%d %s | head %s | mb %s",
      frame, regline(), head(8), mailbox()))
  end
  if DUMPS[frame] then
    local path = string.format("dumps/p229-f%04d.txt", frame)
    local ok, err = pcall(dump, path)
    if not ok then print("[p229] f" .. frame .. " dump failed: " .. tostring(err)) end
  end
  if frame == 614 then print("[p229] dumps written for frames 609-614") end
end, "p229")
