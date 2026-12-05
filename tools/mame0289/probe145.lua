-- probe145.lua: tap the DSP's command-port window 0x3400000-0x34000FF for frames 505-520.
-- The DSP code stores to DM(0x03400000/0x03400001) constantly; if the video mode set is pushed through
-- that port (and forwarded internally, which would explain why no store to the Voodoo window, no PPC
-- aperture traffic and no window tap ever showed it), the burst should be visible here.
local mame = manager.machine
local data = mame.devices[":dsp1"].spaces["data"]
local frame = 0
local FIRST, LAST = 505, 520
local hits = {}
local counts = {}
local function on_write(offset, val, mask)
  if frame < FIRST or frame > LAST then return end
  counts[frame] = (counts[frame] or 0) + 1
  if #hits < 60 then
    hits[#hits + 1] = string.format("frame %d  0x%08X = 0x%08X (mask 0x%08X)", frame, offset, val, mask)
  end
end
local function main()
  local ok, err = pcall(function()
    data:install_write_tap(0x3400000, 0x34000FF, "p145", on_write)
  end)
  print("[p145] tap 0x3400000-0x34000FF: " .. (ok and "ok" or ("FAILED: " .. tostring(err))))
end
local function summary()
  local total = 0
  print("[p145] command-port writes per frame, 505-520:")
  for f = FIRST, LAST do
    local n = counts[f] or 0
    total = total + n
    print(string.format("[p145]   frame %d: %d", f, n))
  end
  print(string.format("[p145] total in window: %d", total))
  for _, line in ipairs(hits) do print("[p145]   " .. line) end
end
main()
emu.register_frame_done(function()
  frame = frame + 1
  if frame == LAST then summary() end
end, "p145")
