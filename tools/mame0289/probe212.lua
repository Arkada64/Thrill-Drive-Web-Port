-- probe212: does the machine run the upload at 0x800038CC and its opcode-8 poll, and what does the board
-- return to the poll's own reads?
--
-- probe211 sampled 0x02480000 once per frame: 0x0FFFF03F all through the init and 0x0FFFF03F/0x0FFFF43F
-- from frame 593 on. Bits 8-11 of that word are what 0x80002DF4 tests (`mtcrf 0x04,r0` puts bits 8-11 in
-- CR5, and 0x80002E50 branches to the "keep waiting" path while they are zero), so a frame boundary never
-- shows the state the poll must see. Instruction fetches are readable through taps on the program space
-- even though dword data taps on 0x78000000 count zero, so this probe taps the poll's read call at
-- 0x80002E24 and samples the DSP words inside the tap - the value the board returns for that exchange,
-- not the frame's last one.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe212.lua > run212.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]
local dm = manager.machine.devices[":dsp1"].spaces["data"]

local frames = 0
local calls = 0
local poles = 0
local samples = {}
local order = {}

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end

local function word(addr)
  local ok, v = pcall(function() return dm:read_u32(addr) end)
  if ok then return v & 0xFFFFFFFF end
  return nil
end

local function tap(addr, name, fn)
  -- The space masks addresses to 0x7FFFFFFF (`start address is outside of the global address mask
  -- 7fffffff, did you mean 3e34 ?`), so the tap range is the masked mirror - the same quirk the RAM
  -- write tap hit for 0x803E3FF4.
  local m = addr & 0x7FFFFFFF
  local ok, err = pcall(function()
    sp:install_read_tap(m, m + 3, name, function(offset, data, mask)
      fn()
      return data
    end)
  end)
  print("[p212] tap " .. name .. " at 0x" .. string.format("%08X", addr) .. ": " ..
    (ok and "installed" or ("failed: " .. tostring(err))))
end

-- Control: the parameter self-test and the main loop are both measured to run.
tap(0x80003E34, "selftest", function() end)
tap(0x800022B4, "mainloop", function() end)
-- The call site of the upload, and the upload's own entry.
tap(0x80005A40, "call_38cc", function()
  calls = calls + 1
  if calls <= 3 then print(string.format("[p212] f%d 0x80005A40 bl 0x800038CC #%d", frames, calls)) end
end)
-- The opcode-8 poll's entry and its per-read call site.
tap(0x80002DF4, "poll_entry", function() end)
tap(0x80002E24, "poll_read", function()
  poles = poles + 1
  local a = word(0x02480000)
  local b = word(0x02480048)
  local key = (a and u32(a) or "?") .. "/" .. (b and u32(b) or "?")
  if samples[key] == nil then
    samples[key] = 0
    order[#order + 1] = key
    if #order <= 24 then
      print(string.format("[p212] f%d poll read #%d: 0x02480000=%s 0x02480048=%s",
        frames, poles, a and u32(a) or "?", b and u32(b) or "?"))
    end
  end
  samples[key] = samples[key] + 1
end)
-- The upload's five descriptor groups all pass through the runner.
tap(0x80002F30, "runner", function() end)

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 700 then
    print(string.format("[p212] call site hits %d, poll reads %d, distinct board states %d", calls, poles, #order))
    for _, k in ipairs(order) do
      print(string.format("[p212]   0x02480000/0x02480048 = %s, %d reads", k, samples[k]))
    end
    manager.machine:exit()
  end
end)
