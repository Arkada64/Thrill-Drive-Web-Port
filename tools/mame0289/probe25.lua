-- probe25.lua: who calls 0x800A6F70?
--
-- That routine has no static call site in the 4 MB program image and no literal pointer to it,
-- so it is reached indirectly.  While the boot sits in udelay(16000) it is inside our routine's
-- frame chain, and we can read the caller straight off the stack:
--
--   udelay frame (0x50 bytes): its own saved LR at r1+0x58  -> 0x800A7148 for the ADC wait
--   our frame  = r1+0x50, its saved LR at +0x78             -> r1+0xC8  (the caller's LR)
--
-- The override on 0x7d000002 keeps the machine at that wait; every frame we look for a PC inside
-- udelay whose saved LR is the ADC poll, then print the word at r1+0xC8.
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local forced = 0
pcall(function()
  sp:install_read_tap(0x7D000000, 0x7D0000FF, "p25adc", function(off, data, mask)
    if (off % 0x100) == 0x00 and mask == 0x0000FF00 then
      forced = forced + 1
      return data & ~mask
    end
    return data
  end)
end)

local function reg(n)
  local ok, v = pcall(function() return cpu.state[n].value end)
  if ok then return v end
  return nil
end

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a) end)
  if ok then return v end
  return nil
end

local printed = {}
local frames = 0

local function on_frame()
  frames = frames + 1
  local pc = reg("PC") or 0
  local r1 = reg("R1") or 0
  if pc >= 0x8000A9D4 and pc <= 0x8000AA60 and r1 > 0x1000 then
    local lr = u32(r1 + 0x58)
    if lr == 0x800A7148 then
      local caller = u32(r1 + 0xC8)
      local key = string.format("%08X", caller or 0)
      if not printed[key] then
        printed[key] = true
        print(string.format("[p25] f=%d pc=%08X r1=%08X udelay_lr=%08X our_frame=%08X caller_lr=%08X stack=%s",
          frames, pc, r1, lr, r1 + 0x50, caller or 0,
          table.concat({ string.format("%08X", u32(r1 + 0x78) or 0),
                         string.format("%08X", u32(r1 + 0xC0) or 0),
                         string.format("%08X", u32(r1 + 0xC4) or 0),
                         string.format("%08X", u32(r1 + 0xC8) or 0),
                         string.format("%08X", u32(r1 + 0xCC) or 0),
                         string.format("%08X", u32(r1 + 0xD0) or 0) }, " "))
        )
      end
    end
  end
  if frames % 120 == 0 then
    print(string.format("[p25] f=%d pc=%08X forced=%d callers_seen=%d", frames, pc, forced,
      (function() local n = 0 for _ in pairs(printed) do n = n + 1 end return n end)()))
  end
end

local ok = pcall(function() emu.register_frame_done(on_frame, "p25") end)
if not ok then ok = pcall(function() emu.register_frame(on_frame, "p25") end) end
print("[p25] hook ok=" .. tostring(ok))
