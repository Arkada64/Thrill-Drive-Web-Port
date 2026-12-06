-- probe211: what the board's parameter word at 0x02480000 holds during the 2D init, and what the write
-- of 0 to 0x02480048 does.
--
-- The engine now passes 0x80003E34's parameter self-test and stops in the upload at 0x800038CC: its
-- fourth descriptor group (0x12480084, 0x8000183F, 0x6C400340, 0) is opcode 8, which runs 0x80002DF4.
-- That routine writes 0 to parameter address 0x02480048 (`li r0,0x02480000; addic r3,r0,0x48;
-- li r4,0; bl 0x8000614C` at 0x80002E00-0x80002E14) and then polls 0x02480000
-- (`li r3,0x02480000; addic r4,r1,0x40; bl 0x800061EC` at 0x80002E24-0x80002E2C), 200 reads per outer
-- pass and 100 outer passes, before returning 0x20000000. Nothing in the engine answers either address.
-- This probe samples the window the two sides use, at every frame boundary through the init, and prints
-- the PC beside each change so the same value can be told apart from the test's own writes.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe211.lua > run211.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local dsp = manager.machine.devices[":dsp1"]
local dm = dsp.spaces["data"]

local frames = 0
local prev = {}

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end
local function pc() return cpu.state["PC"].value & 0xFFFFFFFF end

local function word(addr)
  local ok, v = pcall(function() return dm:read_u32(addr) end)
  if ok then return v end
  return nil
end

-- The whole window once, so the probe shows what is there before the poll touches it.
emu.register_frame_done(function()
  frames = frames + 1

  if frames == 30 then
    print("[p211] data space 0x02480000-0x0248007F at frame 30:")
    for addr = 0x02480000, 0x0248007C, 4 do
      local v = word(addr)
      print(string.format("[p211]   0x%08X = %s", addr, v and u32(v) or "(unreadable)"))
    end
  end

  -- 0x02480000-0x0248004C every frame, printing only what changes (the poll's own reads cannot be seen:
  -- taps count zero on this driver, probe201/207).
  if frames >= 400 and frames <= 700 then
    for i = 0, 19 do
      local addr = 0x02480000 + 4 * i
      local v = word(addr)
      if v ~= prev[i] then
        print(string.format("[p211] f%d @%08X  0x%08X: %s -> %s", frames, pc(), addr,
          prev[i] and u32(prev[i]) or "(start)", v and u32(v) or "(unreadable)"))
        prev[i] = v
      end
    end
  end

  if frames == 702 then
    print("[p211] done")
    manager.machine:exit()
  end
end)
