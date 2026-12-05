-- probe153.lua: the load routine 0x02028C assembles I1 from two halves read out of shared RAM at 0x00400000.
-- Trace actions don't execute in this build, so read the packet instead: scan shared RAM for the hSync
-- window address 0x02400188 and dump the first 64 dwords of the buffer at every frame across the switch.
local mame = manager.machine
local data = mame.devices[":dsp1"].spaces["data"]
local frame = 0
local seen = {}
local scanning = false
local scans = 0
local function regs(label)
  print(string.format("[p153] %s: backPorch=0x%08X videoDimensions=0x%08X",
    label, data:read_u32(0x2400082), data:read_u32(0x2400083)))
end
local function dumphead(f)
  local out = {}
  for i = 0, 63 do
    local v = data:read_u32(0x400000 + i * 4)
    if v ~= 0 then out[#out + 1] = string.format("%02X:%08X", i, v) end
  end
  if #out > 0 then print(string.format("[p153] f%d shared 0x400000: %s", f, table.concat(out, " "))) end
end
local function main()
  local dbg = mame.debugger
  if not dbg then print("[p153] no debugger"); return end
  pcall(function() dbg.execution_state = "run" end)
end
main()
emu.register_periodic(function()
  if not scanning then return end
  scans = scans + 1
  for i = 0, 2047 do                             -- 0x400000-0x401FFF, the first 8 KB of the buffer
    local v = data:read_u32(0x400000 + i * 4)
    if v == 0x02400188 then
      local a = 0x400000 + i * 4
      if not seen[a] then
        seen[a] = true
        local ctx = {}
        for j = -3, 3 do
          ctx[#ctx + 1] = string.format("%+d:%08X", j, data:read_u32(a + j * 4))
        end
        print(string.format("[p153] f%d PACKET hSync ptr at %X: %s", frame, a, table.concat(ctx, " ")))
      end
    end
  end
end, "p153")
emu.register_frame_done(function()
  frame = frame + 1
  if frame == 502 then
    scanning = true
    regs("frame 502")
  elseif frame >= 505 and frame <= 517 then
    dumphead(frame)
    if frame == 513 or frame == 516 then regs("frame " .. frame) end
  elseif frame == 518 then
    scanning = false
    print(string.format("[p153] scans=%d distinct packet sites=%d", scans, (function() local n = 0 for _ in pairs(seen) do n = n + 1 end return n end)()))
  end
end, "p153")
