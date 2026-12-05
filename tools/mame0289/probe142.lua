-- probe142.lua: does the video-register traffic pass through the PowerPC's PCI aperture?
--
-- MAME can execute a queued Voodoo register write inside another device's access, so the pc that
-- error.log prints (0x02028C) may be the trigger rather than the writer. The PowerPC aperture is the
-- wire observable from Lua - the DSP's Voodoo window is a submapped device map that shadows taps - so
-- tap it across the mode set that probe 139 dated to frames 513-516.
--
-- Counts every write in 0x74000000-0x7FFFFFFF, counts writes per frame in 505-520, and separates those
-- whose low 10 bits fall in the video register span 0x200-0x23F (vRetrace 0x204, backPorch 0x208,
-- videoDimensions 0x20C, hSync 0x220, vSync 0x224, maxRgbDelta 0x230). Keeps the first 40 of each.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 14
--                                        -autoboot_script probe142.lua

local mame = manager.machine

local FIRST_FRAME, LAST_FRAME = 505, 520
local KEEP = 40

local frame = 0
local total = 0
local windowCount = 0
local videoCount = 0
local perFrame = {}
local windowFirst = {}
local videoFirst = {}

local function keep(list, text)
  if #list < KEEP then list[#list + 1] = text end
end

local function on_write(offset, data, mask)
  total = total + 1
  if frame < FIRST_FRAME or frame > LAST_FRAME then
    return
  end
  windowCount = windowCount + 1
  perFrame[frame] = (perFrame[frame] or 0) + 1
  keep(windowFirst, string.format("frame %d  0x%08X = 0x%08X", frame, offset, data))
  local low = offset % 0x400
  if low >= 0x200 and low <= 0x23F then
    videoCount = videoCount + 1
    keep(videoFirst, string.format("frame %d  0x%08X = 0x%08X (mask 0x%08X, low 0x%03X)",
      frame, offset, data, mask, low))
  end
end

local function install()
  local tapped = {}
  for tag, dev in pairs(mame.devices) do
    local ok, space = pcall(function() return dev.spaces["program"] end)
    if ok and space and space.address_mask >= 0x74000000 then
      local ok2, err = pcall(function()
        space:install_write_tap(0x74000000, 0x7FFFFFFF, "p142", on_write)
      end)
      tapped[#tapped + 1] = string.format("%s (program mask 0x%08X): tap %s", tag, space.address_mask,
        ok2 and "ok" or ("FAILED: " .. tostring(err)))
    end
  end
  for _, line in ipairs(tapped) do print("[p142] " .. line) end
  if #tapped == 0 then print("[p142] no device's program space covers 0x74000000") end
end

local function summary()
  print(string.format("[p142] total writes in 0x74000000-0x7FFFFFFF over the run: %d", total))
  local silent = true
  print("[p142] writes per frame, 505-520:")
  for f = FIRST_FRAME, LAST_FRAME do
    local n = perFrame[f] or 0
    if n > 0 then silent = false end
    print(string.format("[p142]   frame %d: %d", f, n))
  end
  print(string.format("[p142] window 505-520 total: %d, of which video span 0x200-0x23F: %d",
    windowCount, videoCount))
  for _, line in ipairs(windowFirst) do print("[p142]   " .. line) end
  for _, line in ipairs(videoFirst) do print("[p142]   video: " .. line) end
  if silent then
    print("[p142] verdict: the aperture is silent for the whole window; the mode set does not travel this wire")
  else
    print("[p142] verdict: the aperture carries traffic during the window, listed above")
  end
end

install()
emu.register_frame_done(function()
  frame = frame + 1
  if frame == LAST_FRAME then summary() end
end, "p142")
