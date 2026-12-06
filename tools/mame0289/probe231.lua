-- probe231: the dispatch table itself, out of :dsp1's data space.
--
-- probe228 established that `I0 = DM(0x00028283, I0)` yields the *address* of the handler
-- for a packet index in bits 47..16 of the 48-bit word at that offset, and that entries
-- `0x00`-`0x110` hold handler addresses while `0x111` onward is data.  It only ever saw the
-- six indices the application happened to dispatch (0x00, 0x01, 0x02, 0x03, 0x42, 0x62),
-- which is what the engine's HANDLERS map has.  The guest's own lists use more (index 0x05
-- stops every walk today), so this dumps the whole block once and the stride can be read
-- off the data instead of assumed:
--
--   dumps/p231-f<frame>.txt   u16 and u32 over 0x28283-0x282C3 (entry 0x00-0x10 by the
--                             stride-1 reading) and 0x28283-0x28D03 (the whole 0x00-0x110
--                             block at the stride-4 reading), plus the register file.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe231.lua > run231.log 2>&1

local mame = manager.machine
local dsp = mame.devices[":dsp1"]
local dspace = dsp.spaces["data"]
local frame = 0

local BASE = 0x28283
local NARROW = 0x0040          -- 0x28283-0x282C3: entry 0x10 at stride 1
local STRIDE4 = 0x0441         -- 0x28283-0x28D03: 0x110 entries at stride 4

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

local REGS = { "PC", "I4", "I0", "I14", "R14", "R0" }

local function regline()
  local t = {}
  for _, n in ipairs(REGS) do t[#t + 1] = n .. "=" .. u32(reg(n)) end
  return table.concat(t, " ")
end

-- A handler address is what probe228 saw: 0x0002xxxx, which is what read_u32 returns for the
-- entry (the 32-bit destination takes bits 47..16 of the 48-bit word).
local function looks_like_address(v)
  if v == nil then return false end
  return v >= 0x20040 and v <= 0x2FFFF
end

local function entries(stride, count)
  local out = {}
  for i = 0, count - 1 do
    local a = BASE + i * stride
    local v = r32(a)
    out[#out + 1] = string.format("#%03X @%06X = %s%s", i, a, u32(v),
      looks_like_address(v) and "" or "  (not an address)")
  end
  return out
end

local function win(f, kind, base, len)
  local rd = (kind == "u16") and r16 or r32
  local fmt = (kind == "u16") and "%04X" or "%08X"
  f:write(string.format("# %s 0x%06X-0x%06X\n", kind, base, base + len - 1))
  for a = base, base + len - 1, 8 do
    local t = {}
    for i = 0, 7 do t[#t + 1] = string.format(fmt, rd(a + i) or 0) end
    f:write(string.format("%06X: %s\n", a, table.concat(t, " ")))
  end
end

local function dump(path)
  local f = assert(io.open(path, "w"))
  f:write("# probe231 dispatch table at frame ", frame, "\n")
  f:write("# regs ", regline(), "\n")
  pcall(win, f, "u16", BASE, NARROW)
  pcall(win, f, "u32", BASE, NARROW)
  pcall(win, f, "u32", BASE, STRIDE4)
  f:write("# entries, stride 1 (entry i at 0x28283 + i)\n")
  for _, s in ipairs(entries(1, 0x111)) do f:write(s, "\n") end
  f:write("# entries, stride 4 (the reading that does NOT match probe228)\n")
  for _, s in ipairs(entries(4, 0x11)) do f:write(s, "\n") end
  f:close()
end

local DUMPS = { [600] = true, [610] = true, [620] = true }

emu.register_frame_done(function()
  frame = frame + 1
  if frame >= 590 and frame <= 626 and frame % 4 == 0 then
    print(string.format("[p231] f%d %s | #00 %s #05 %s #42 %s",
      frame, regline(), u32(r32(BASE)), u32(r32(BASE + 5)), u32(r32(BASE + 0x42))))
  end
  if DUMPS[frame] then
    local path = string.format("dumps/p231-f%04d.txt", frame)
    local ok, err = pcall(dump, path)
    if not ok then print("[p231] f" .. frame .. " dump failed: " .. tostring(err)) end
  end
  if frame == 620 then print("[p231] dumps written for frames 600, 610, 620") end
end, "p231")
