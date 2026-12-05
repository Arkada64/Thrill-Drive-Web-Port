-- probe84.lua: diagnostic - what do the write taps report (PC, address, value), unfiltered?
local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local function hex(v) return string.format("%08X", v & 0xFFFFFFFF) end

local shown = 0
local pcs = {}
local n = 0

local function onWrite(off, data, mask)
  n = n + 1
  local p = 0
  local ok, v = pcall(function() return cpu.state["PC"].value end)
  if ok and type(v) == "number" then p = v end
  local a = off & 0xFFFFFFFF
  pcs[hex(p)] = (pcs[hex(p)] or 0) + 1
  if shown < 25 then
    shown = shown + 1
    print(string.format("[p84] w at=%s val=%02X pc=%s n=%d", hex(a), data & 0xFF, hex(p), n))
  end
end

print("install: " .. tostring(pcall(function() sp:install_write_tap(0x7D010000, 0x7D01FFFF, "s", onWrite) end)))
pcall(function() sp:install_write_tap(0x7D040000, 0x7D05FFFF, "l", onWrite) end)
pcall(function() sp:install_write_tap(0x80251BAC, 0x80253BE0, "r", onWrite) end)

local frames = 0
local function tick()
  frames = frames + 1
  if frames ~= 700 then return end
  print(string.format("[p84] total=%d", n))
  local keys = {}
  for k in pairs(pcs) do keys[#keys + 1] = k end
  table.sort(keys)
  for i = 1, math.min(#keys, 15) do
    print(string.format("[p84] pc=%s n=%d", keys[i], pcs[keys[i]]))
  end
end
emu.register_frame_done(tick, "p84")
