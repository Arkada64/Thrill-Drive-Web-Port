-- probe44.lua: what does the SHARC's DMA status register read actually do?
--
-- probe42 tried to read IOP register 0x37 (dma_status) at byte addresses 0x6E and 0xDC and both
-- threw. The error text is the useful part: sharc.cpp's iop_r names the register it resolved
-- ("sharc_iop_r: Unimplemented IOP reg %02X at %08X"), which reveals the offset/width convention
-- of this data space and therefore whether 0x37 was reached at all.
--
-- Prints the message for a set of candidate addresses, plus a control write/read on plain work
-- RAM to show whether Lua space writes take effect in this build (probe41's marker write to
-- 0x78000000 appeared to vanish, which needs explaining before any negative result is trusted).
--
-- Runs under: mame -autoboot_script probe44.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 5

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local dsp = mame.devices[":dsp1"]
local sp = cpu.spaces["program"]
local dspace = dsp.spaces["data"]

local frames = 0
local done = false

local function try(label, fn)
  local ok, v = pcall(fn)
  if ok then
    print(string.format("[p44] %s -> %s", label, tostring(v)))
  else
    local msg = tostring(v)
    if #msg > 120 then msg = msg:sub(1, 120) end
    print(string.format("[p44] %s ERR %s", label, msg))
  end
end

local function run()
  done = true

  print("[p44] --- iop candidates ---")
  try("dsp read_u16 0x6E", function() return dspace:read_u16(0x6E) end)
  try("dsp read_u32 0xDC", function() return dspace:read_u32(0xDC) end)
  try("dsp read_u32 0x6E", function() return dspace:read_u32(0x6E) end)
  try("dsp read_u16 0x00", function() return dspace:read_u16(0x00) end)

  print("[p44] --- lua write sanity ---")
  try("ram read before", function() return sp:read_u32(0x00200010) end)
  try("ram write", function() sp:write_u32(0x00200010, 0x12345678); return "ok" end)
  try("ram read after", function() return sp:read_u32(0x00200010) end)
  try("cg read before", function() return sp:read_u32(0x78000000) end)
  try("cg write", function() sp:write_u32(0x78000000, 0x12345678); return "ok" end)
  try("cg read after", function() return sp:read_u32(0x78000000) end)
end

local function tick()
  frames = frames + 1
  if frames == 300 and not done then run() end
end

local ok = pcall(function() emu.register_frame_done(tick, "p44") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p44") end) end
print("[p44] hook ok=" .. tostring(ok))
