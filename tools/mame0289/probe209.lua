-- probe209: the parameter window word by word, every frame, across the 2D init's self-test.
--
-- 0x80003E34 checks, in order: write 0 to 0x03500000 (0x80003F34), read 0x03500000 == 0x0001121A
-- (0x80003F4C-0x80003F64), read 0x03500002's high half == 0x0400 (0x80003F70-0x80003F98), then write
-- 0xFFFFFFFF to 0x03500004 and require (read & 0xFFFFFFF0) == 0xFF000000 (0x80003FA4-0x80003FEC),
-- then a rotating pattern. probe206 saw the window unchanged between frames 545 and 600 while the
-- machine passed the test, so this samples all 16 words at every frame and prints only what changes.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe209.lua > run209.log 2>&1

local dsp = manager.machine.devices[":dsp1"]
local dm = dsp.spaces["data"]

local frames = 0
local prev = {}

local function word(addr)
  local ok, v = pcall(function() return dm:read_u32(addr) end)
  if ok then return v end
  return nil
end

emu.register_frame_done(function()
  frames = frames + 1

  if frames == 30 then
    print("[p209] data space rows 0x034FFF00-0x035000FF, step 4:")
    local broken, first, last = 0, nil, nil
    for addr = 0x034FFF00, 0x035000FF, 4 do
      local ok, v = pcall(function() return dm:read_u32(addr) end)
      if ok then
        first = first or addr
        last = addr
        print(string.format("[p209]   0x%08X = %08X", addr, v & 0xFFFFFFFF))
      else
        broken = broken + 1
        print(string.format("[p209]   0x%08X read fails", addr))
      end
    end
    print(string.format("[p209] readable %s..%s, %d failures", first and string.format("0x%08X", first) or "none",
      last and string.format("0x%08X", last) or "none", broken))
  end

  if frames >= 500 and frames <= 610 then
    for i = 0, 0x10 do
      local addr = 0x03500000 + i
      local v = word(addr)
      if v ~= prev[i] then
        print(string.format("[p209] f%d word 0x%08X: %s -> %s", frames, addr,
          prev[i] and string.format("%08X", prev[i] & 0xFFFFFFFF) or "(start)",
          v and string.format("%08X", v & 0xFFFFFFFF) or "(unreadable)"))
        prev[i] = v
      end
    end
  end

  if frames == 612 then manager.machine:exit() end
end)
