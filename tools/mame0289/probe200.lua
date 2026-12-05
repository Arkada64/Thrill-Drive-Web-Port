-- probe200: the DSP's own view of the comm mailbox, plus the registers the toggle uses.
-- konppc maps both sides at the same SHARC data address: a READ there is m_dsp_comm_ppc (the host's
-- byte) and a WRITE is m_dsp_comm_sharc (the DSP's byte that the PowerPC reads at 0x780C0003), so the
-- interleaved taps give the exact sequence per host write, including the host stores the PPC-side taps
-- cannot see. R14 is the mask at 0x20087 and decides whether the answer keeps or clears bit 7.
local dsp = manager.machine.devices[":dsp1"]
local data = dsp.spaces["data"]
local frame = 0
local shown = 0

local function log(s)
  shown = shown + 1
  if shown <= 4000 then print(s) end
end

data:install_read_tap(0x03400000, 0x03400003, "p200_comm_rd", function(offset, value, mask)
  log(string.format("[p200] f%d RD  +%X = %02X (mask %08X)", frame, offset, value & 0xff, mask))
  return value
end)
data:install_write_tap(0x03400000, 0x03400003, "p200_comm_wr", function(offset, value, mask)
  log(string.format("[p200] f%d WR  +%X = %02X (mask %08X)", frame, offset, value & 0xff, mask))
  return value
end)

local function reg(name)
  local ok, item = pcall(function() return dsp.state[name] end)
  if ok and item ~= nil then
    local ok2, v = pcall(function() return item.value end)
    if ok2 then return v end
  end
  return nil
end

local function dumpregs()
  local names = {"PC", "R0", "R1", "R2", "R3", "R13", "R14", "R15", "I0", "M0", "USTAT1", "USTAT2", "MODE1", "IMASK"}
  local parts = {}
  for _, n in ipairs(names) do
    local v = reg(n)
    parts[#parts + 1] = n .. "=" .. (v and string.format("%08X", v) or "?")
  end
  print("[p200] f" .. frame .. " " .. table.concat(parts, " "))
end

emu.register_frame_done(function()
  frame = frame + 1
  if frame >= 486 and frame <= 500 then dumpregs() end
  if frame == 600 then manager.machine:exit() end
end)
