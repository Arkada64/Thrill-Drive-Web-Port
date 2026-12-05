-- probe36.lua: which hardware does the idle machine still talk to, and what is in the ROM handlers?
--
-- Established so far: after the boot (frame ~600) the PowerPC never stores to work RAM again, and
-- it spins at 0x800022B0 -> 0x8008A71C dispatching from a message queue whose tail never moves.
-- Exceptions are still taken about once per frame (probe35: SRR0 changes ~1/frame, SRR1 =
-- 0x00008000, MSR = 0x00008000), and the vector table at 0x00000000/0x80000000 branches into ROM
-- (`ba 0xFFF80100`, `0xFFF80200`, ...). The board decodes 31 address bits - hornet_map puts prgrom
-- at 0x7fc00000-0x7fffffff and the observed PC page is 0xFF000000 - so the handlers live at
-- 0x7FF80100+, which is what the ROM dump below reads.
--
-- If the queue is never fed, the feed must be an interrupt whose handler decides there is nothing
-- to do. This probe shows what the idle machine still touches, per device:
--
--   0x7D000000 sysreg_r (inputs)      0x7D010000 sysreg_w (LEDs, irq/motor control)
--   0x7D020000 m48t58 RTC             0x7D030000 K056800 sound interface
--   0x7D040000 GN676 LAN channel 1    0x7D050000 GN676 LAN channel 2   (thrilldgkk is a link game)
--
-- The LAN registers matter most: thrilldgkk is the linked build, and a link handshake that never
-- completes is exactly the kind of thing that would park a frame loop before attract starts.
--
-- Runs under: mame -autoboot_script probe36.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 60

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local stats = {}
local firsts = {}

local regions = {
  { "sysr", 0x7D000000, 0x7D00FFFF },
  { "sysw", 0x7D010000, 0x7D01FFFF },
  { "rtc",  0x7D020000, 0x7D021FFF },
  { "k568", 0x7D030000, 0x7D03000F },
  { "lan1", 0x7D040000, 0x7D04FFFF },
  { "lan2", 0x7D050000, 0x7D05FFFF },
}

for _, r in ipairs(regions) do
  local name, lo, hi = r[1], r[2], r[3]
  stats[name] = { r = 0, w = 0 }
  local ok = pcall(function()
    sp:install_read_tap(lo, hi, "p36r" .. name, function(off, data, mask)
      stats[name].r = stats[name].r + 1
      local key = name .. "r"
      if not firsts[key] then
        firsts[key] = string.format("%08X -> %08X&%08X @f%d", lo + off, data, mask, frames)
      end
      return data
    end)
    sp:install_write_tap(lo, hi, "p36w" .. name, function(off, data, mask)
      stats[name].w = stats[name].w + 1
      local key = name .. "w"
      if not firsts[key] then
        firsts[key] = string.format("%08X <- %08X&%08X @f%d", lo + off, data, mask, frames)
      end
      return data
    end)
  end)
  if not ok then print("[p36] tap failed for " .. name) end
end

local function report(tag)
  local parts = {}
  for _, r in ipairs(regions) do
    local s = stats[r[1]]
    parts[#parts + 1] = string.format("%s r=%d w=%d", r[1], s.r, s.w)
  end
  print(string.format("[p36] %s f=%d %s", tag, frames, table.concat(parts, "  ")))
end

local function dumpRom()
  local path = "dumps/rom36.bin"
  local f = assert(io.open(path, "wb"))
  local ok, data = pcall(function() return sp:read_range(0x7FF80000, 0x7FF83FFF, 8) end)
  if ok then f:write(data) else print("[p36] rom read failed: " .. tostring(data)) end
  f:close()
  print(string.format("[p36] %s written", path))
end

local function tick()
  frames = frames + 1
  if frames % 600 == 0 then report("mark") end
  if frames == 2000 then dumpRom() end
end

local ok = pcall(function() emu.register_frame_done(tick, "p36") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p36") end) end
print("[p36] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    report("stop")
    local keys = {}
    for k in pairs(firsts) do keys[#keys + 1] = k end
    table.sort(keys)
    for _, k in ipairs(keys) do print("[p36] first " .. k .. ": " .. firsts[k]) end
  end)
end)
