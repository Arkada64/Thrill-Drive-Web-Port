-- probe18.lua: recover the caller's r29 out of udelay()'s saved registers.
--
-- udelay (0x8000a9d4) does stmw r26,-0x18(r1) BEFORE stwu r1,-0x50(r1), so the caller's
-- r26..r31 live at r1+0x38..r1+0x4c and its LR at r1+0x58.  That gives the exact byte the
-- boot loop at 0x800a7144/0x800a7148 is polling, which is not 0x7d010002.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local frames = 0

local function msg(s) print("[p18] " .. tostring(s)) end

local function reg(n)
  local ok, v = pcall(function() return cpu.state[n].value end)
  if ok then return v end
  return nil
end

local function u32(a)
  local o, v = pcall(function() return sp:read_u32(a) end)
  if o then return v end
  return nil
end

local function u8(a)
  local o, v = pcall(function() return sp:read_u8(a) end)
  if o then return v end
  return nil
end

local function dump()
  local pc, r1 = reg("PC"), reg("R1")
  if not (pc and r1) then return end
  if pc < 0x8000A9D4 or pc > 0x8000AA5C then
    msg(string.format("f=%d pc=%08X (not in delay)", frames, pc))
    return
  end
  local lr = u32(r1 + 0x58)
  local cr29 = u32(r1 + 0x44)
  local cr30 = u32(r1 + 0x48)
  local cr31 = u32(r1 + 0x4C)
  local poll = cr29 and (cr29 - 0x2F7E)
  local line = string.format("f=%d pc=%08X savedLR=%08X r29=%08X r30=%08X r31=%08X",
    frames, pc, lr or 0, cr29 or 0, cr30 or 0, cr31 or 0)
  if poll then
    line = line .. string.format(" pollAdr=%08X pollByte=%02X", poll, u8(poll) or 0)
    -- the 16 bytes before the polled byte, to recognise the structure it belongs to
    local ctx = {}
    for i = 12, 0, -1 do ctx[#ctx + 1] = string.format("%02X", u8(poll - i) or 0) end
    ctx[#ctx + 1] = string.format("[%02X]", u8(poll) or 0)
    for i = 1, 4 do ctx[#ctx + 1] = string.format("%02X", u8(poll + i) or 0) end
    line = line .. " ctx=" .. table.concat(ctx, " ")
  end
  msg(line)
end

local function on_frame()
  frames = frames + 1
  if frames % 120 == 0 then dump() end
end

local fok = pcall(function() emu.register_frame_done(on_frame, "p18") end)
if not fok then fok = pcall(function() emu.register_frame(on_frame, "p18") end) end
msg("hook ok=" .. tostring(fok))
