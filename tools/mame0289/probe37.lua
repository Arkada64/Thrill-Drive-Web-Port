-- probe37.lua: is the machine really idle, or are the write taps lying?
--
-- probe34 reported exactly 0 work-RAM stores after frame ~600 while the CPU sits at 0x800022B0,
-- and probe36 reported every I/O counter frozen at the same frame. That is a suspiciously clean
-- picture, and there is a known way for it to be false: the driver registers work RAM with
--
--     m_maincpu->ppcdrc_add_fastram(0x00000000, 0x003fffff, false, m_workram);
--
-- and DRC "fast RAM" accesses are compiled inline, which can bypass address-space taps entirely.
-- So "0 stores" could mean "taps stopped seeing them" rather than "nothing is happening".
--
-- This probe does not rely on taps. It reads state through the CPU's own registers:
--
--   r2 = small-data pointer; [r2+4] = queue base; head = [base+0x100], tail = [base+0x104]
--
-- and it dumps work RAM twice (frames 1200 and 3400) so the two images can be compared byte for
-- byte with md5sum. A machine with a running frame loop cannot leave 4 MB unchanged over 2200
-- frames, whatever the taps say.
--
-- Runs under: mame -autoboot_script probe37.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 60

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local lastHead, lastTail, changes = nil, nil, 0
local dumps = {}

local function reg(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok then return v end
  return nil
end

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a) end)
  if ok then return v end
  return nil
end

local function queueState()
  local r2 = reg("R2")
  if r2 == nil then return nil end
  local base = u32(r2 + 4)
  if base == nil then return nil end
  return base, u32(base + 0x100), u32(base + 0x104)
end

local function dumpRam(name)
  local path = "dumps/" .. name .. ".bin"
  local f = assert(io.open(path, "wb"))
  local written = 0
  for a = 0x00000000, 0x003FFFFF, 0x1000 do
    local ok, data = pcall(function() return sp:read_range(a, a + 0xFFF, 8) end)
    if ok then f:write(data); written = written + 0x1000
    else print(string.format("[p37] read failed @%08X: %s", a, tostring(data))) break end
  end
  f:close()
  dumps[#dumps + 1] = path
  print(string.format("[p37] %s written (%d bytes) f=%d", path, written, frames))
end

local function tick()
  frames = frames + 1

  local base, head, tail = queueState()
  if base then
    if lastHead == nil then
      print(string.format("[p37] f=%d r2=%08X base=%08X head=%d tail=%d pc=%08X srr0=%08X",
        frames, reg("R2") or 0, base, head or 0, tail or 0, reg("PC") or 0, reg("SRR0") or 0))
    elseif head ~= lastHead or tail ~= lastTail then
      changes = changes + 1
      if changes <= 12 then
        print(string.format("[p37] f=%d queue moved: head %d->%d tail %d->%d",
          frames, lastHead or -1, head or -1, lastTail or -1, tail or -1))
      end
    end
    lastHead, lastTail = head, tail
  end

  if frames % 600 == 0 then
    print(string.format("[p37] f=%d queue moves=%d pc=%08X srr0=%08X", frames, changes,
      reg("PC") or 0, reg("SRR0") or 0))
  end

  if frames == 1200 then dumpRam("ram37a") end
  if frames == 3400 then dumpRam("ram37b") end
end

local ok = pcall(function() emu.register_frame_done(tick, "p37") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p37") end) end
print("[p37] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    if #dumps < 2 then dumpRam("ram37c") end
    print(string.format("[p37] stop f=%d queue moves=%d r2=%08X", frames, changes, reg("R2") or 0))
  end)
end)
