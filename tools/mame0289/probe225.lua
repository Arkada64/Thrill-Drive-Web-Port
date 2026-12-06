-- probe225: does the mailbox byte move on the frames the handler posts a message?
--
-- The handler at 0x8000202C appends a message to the block at [channel+0x18] (a u16 store at 0x800020B4
-- followed by the pointer advance at 0x800020B0) on the frames where it does not take the early exit at
-- 0x80002074, and the DSP is the other end of that block. If the mailbox byte (0x780C0003) moves only on
-- frames where the pointer moved, then the board's side of it can be tied to that post instead of to a
-- per-frame rate nobody measured.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe225.lua > run225.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local prevLane, prevPtr = nil, nil
local moved, changed, both, movedOnly, changedOnly = 0, 0, 0, 0, 0
local rows = {}

local function m8(a) return sp:read_u8(a & 0x7FFFFFFF) end
local function m32(a) return sp:read_u32(a & 0x7FFFFFFF) & 0xFFFFFFFF end

emu.register_frame_done(function()
  frames = frames + 1
  if frames < 598 or frames > 660 then
    if frames > 660 then
      print(string.format("[p225] %d frames: pointer moved %d, lane3 changed %d, both %d, moved-only %d, changed-only %d",
        frames - 599, moved, changed, both, movedOnly, changedOnly))
      for _, r in ipairs(rows) do print("[p225] " .. r) end
      manager.machine:exit()
    end
    return
  end

  local channel = m32(m32(0x80247AAC))
  local lane = m8(0x780C0003)
  local ptr = m32(channel + 0x18)
  local tag = m8(channel + 0x24)

  if prevLane ~= nil then
    local pm = ptr ~= prevPtr
    local lc = lane ~= prevLane
    if pm then moved = moved + 1 end
    if lc then changed = changed + 1 end
    if pm and lc then both = both + 1 elseif pm then movedOnly = movedOnly + 1 elseif lc then changedOnly = changedOnly + 1 end
    if #rows < 24 then
      rows[#rows + 1] = string.format("f%d lane3=%02X tag=%02X ptr=%08X moved=%s changed=%s",
        frames, lane, tag, ptr, tostring(pm), tostring(lc))
    end
  end
  prevLane, prevPtr = lane, ptr
end)
