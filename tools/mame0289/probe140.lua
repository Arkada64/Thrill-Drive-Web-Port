-- probe140.lua: dump the Voodoo register file through the SHARC's window (readable from :dsp1 data
-- space at 0x2400000-0x2400FFF, regnum = low byte, chipmask = bits 8-11) at frame 520.
local mame = manager.machine
local data = mame.devices[":dsp1"].spaces["data"]
local frame = 0
local function dump()
  print("[p140] chipmask 0 (0x2400000-0x24000FF), non-zero words:")
  for reg = 0, 0xFF do
    local v = data:read_u32(0x2400000 + reg)
    if v ~= 0 then print(string.format("[p140]   reg 0x%02X = 0x%08X", reg, v)) end
  end
  print("[p140] chipmask 1 (0x2400100-0x24001FF), non-zero words:")
  for reg = 0, 0xFF do
    local v = data:read_u32(0x2400100 + reg)
    if v ~= 0 then print(string.format("[p140]   reg 0x%02X = 0x%08X", reg, v)) end
  end
  print("[p140] done")
end
local function tick()
  frame = frame + 1
  if frame == 520 then local ok, err = pcall(dump); if not ok then print("[p140] failed: " .. tostring(err)) end end
end
emu.register_frame_done(tick, "p140")
