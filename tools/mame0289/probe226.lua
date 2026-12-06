-- probe226: is the mailbox byte's bit 7 the DSP status word's bit 10?
--
-- probe225 showed mail3 changing 27 times over 62 frames while the handler's message pointer moved only 5
-- times, so the byte is not tied to the post. The DSP's data-space status word at 0x02480000 is the other
-- board-side state the engine models, and probe211 watched its bit 10 alternate from frame 593 on - the same
-- period the mailbox shows once the pointer stops. This samples all three per frame and counts how often
-- lane 3's bit 7 equals that bit.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe226.lua > run226.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]
local dsp = manager.machine.devices[":dsp1"]

local frames = 0
local same, diff = 0, 0
local rows = {}

local function m8(a) return sp:read_u8(a & 0x7FFFFFFF) end
local function m32(a) return sp:read_u32(a & 0x7FFFFFFF) & 0xFFFFFFFF end
local function dspw(a)
  local ok, v = pcall(function() return dsp.spaces["data"]:read_u32(a) end)
  if ok and v ~= nil then return v & 0xFFFFFFFF end
  return 0
end

emu.register_frame_done(function()
  frames = frames + 1
  if frames < 598 or frames > 680 then
    if frames > 680 then
      print(string.format("[p226] %d frames: lane3 bit7 equals status bit10 on %d, differs on %d", frames - 599, same, diff))
      for _, r in ipairs(rows) do print("[p226] " .. r) end
      manager.machine:exit()
    end
    return
  end
  local lane = m8(0x780C0003)
  local status = dspw(0x02480000)
  local channel = m32(m32(0x80247AAC))
  local tag = m8(channel + 0x24)
  local eq = ((lane >> 7) & 1) == ((status >> 10) & 1)
  if eq then same = same + 1 else diff = diff + 1 end
  if #rows < 26 then
    rows[#rows + 1] = string.format("f%d lane3=%02X status=%08X bit10=%d tag=%02X equal=%s",
      frames, lane, status, (status >> 10) & 1, tag, tostring(eq))
  end
end)
