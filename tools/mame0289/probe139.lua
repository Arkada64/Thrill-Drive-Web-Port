-- probe139.lua: is there a table for the four video-timing words in the SHARC's data memory?
--
-- One run, two passes over the same four words (hSync 0x025B0027, vSync 0x01A60006, backPorch
-- 0x001B0028 read back from the register file, videoDimensions 0x01800200):
--   * frames 500, 505, 508, 511, 513, 516 - read back backPorch(0x82)/videoDimensions(0x83) and scan
--     shared RAM, so a transient staging table is caught either side of the mode set (probe 141's job);
--   * frames 519+ - sweep the remaining ranges one per frame, so one bad range cannot lose the others
--     (the earlier per-range pass). The IOP hole at 0x00020000-0x0002003F aborts a sweep that starts
--     at 0, so it is stepped over; 0x3500000 is the K033906's PCI config space, not memory.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 18
--                                        -autoboot_script probe139.lua

local mame = manager.machine
local data = mame.devices[":dsp1"].spaces["data"]

local wanted = {
  [0x025B0027] = "hSync",
  [0x01A60006] = "vSync",
  [0x001B0028] = "backPorch",
  [0x01800200] = "videoDimensions",
}

local sampleFrames = { 500, 505, 508, 511, 513, 516 }
local ranges = {
  { 0x00020040, 0x0003FFFF, "internal 0x20040-0x3FFFF (IOP hole skipped)" },
  { 0x00040000, 0x0007FFFF, "internal 0x40000-0x7FFFF" },
  { 0x03000000, 0x0300FFFF, "0x3000000-0x300FFFF" },
  { 0x03600000, 0x0363FFFF, "0x3600000-0x363FFFF" },
  { 0x02400000, 0x02400FFF, "voodoo window 0x2400000-0x2400FFF" },
}

local function scan(lo, hi, label, prefix)
  local hits = 0
  for addr = lo, hi - 1 do
    local val = data:read_u32(addr)
    local name = wanted[val]
    if name then
      hits = hits + 1
      print(string.format("[p139] %sHIT %s = 0x%08X at 0x%08X", prefix, name, val, addr))
    end
  end
  print(string.format("[p139] %sscanned %s: %d words, %d hits", prefix, label, hi - lo, hits))
end

local function sample(f)
  local bp = data:read_u32(0x2400082)
  local vd = data:read_u32(0x2400083)
  print(string.format("[p139] frame %d: backPorch(0x82)=0x%08X videoDimensions(0x83)=0x%08X", f, bp, vd))
  scan(0x400000, 0x43FFFF, "shared 0x400000-0x43FFFF", "frame " .. f .. " ")
end

local frame, si, ri = 0, 1, 1

local function tick()
  frame = frame + 1
  if si <= #sampleFrames and frame == sampleFrames[si] then
    local f = sampleFrames[si]
    si = si + 1
    local ok, err = pcall(sample, f)
    if not ok then print("[p139] sample failed: " .. tostring(err)) end
  elseif si > #sampleFrames and ri <= #ranges and frame >= 519 then
    local r = ranges[ri]
    ri = ri + 1
    local ok, err = pcall(scan, r[1], r[2], r[3], "")
    if not ok then print("[p139] range failed: " .. r[3] .. " -- " .. tostring(err)) end
    if ri > #ranges then print("[p139] done") end
  end
end

emu.register_frame_done(tick, "p139")
