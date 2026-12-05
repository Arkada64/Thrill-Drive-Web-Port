-- probe72.lua: dump the 2D state while the second console screen is up.
--
-- probe 67 dates the text screen: the console's first state spans frames 368-425 (152 tilemap
-- entries), the state with "RTC OK" spans 426-483 (166 entries), and the 2D init clears it at 484.
-- Frame 460 sits inside the second window, so this writes the same three dumps probe 66 took at
-- frame 420 - registers, tile RAM, char RAM - for `snap/p63_f0469.png` to be checked against.
--
--   f460_regs.hex   256 bytes from 0x74000000 (the K037122 register file)
--   f460_tile.hex   128 KB from 0x74020000 (CLUT at 0x00000, tilemap at 0x08000)
--   f460_char.hex   256 KB from 0x74040000 (the selected char bank)
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 15
--                                        -autoboot_script probe72.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0

local function hexdump(path, from, count)
  local fh, err = io.open(path, "w")
  if not fh then
    print("[p72] cannot open " .. path .. ": " .. tostring(err))
    return
  end
  local chunk = {}
  for i = 0, count - 1 do
    local ok, v = pcall(function() return sp:read_u8((from + i) & 0x7FFFFFFF) end)
    chunk[#chunk + 1] = string.format("%02x", (ok and type(v) == "number") and v or 0)
    if #chunk == 64 then
      fh:write(table.concat(chunk), "\n")
      chunk = {}
    end
  end
  if #chunk > 0 then fh:write(table.concat(chunk), "\n") end
  fh:close()
  print(string.format("[p72] wrote %s (%d bytes from 0x%08X)", path, count, from))
end

local function tick()
  frames = frames + 1
  if frames == 460 then
    hexdump("dumps/f460_regs.hex", 0x74000000, 0x100)
    hexdump("dumps/f460_tile.hex", 0x74020000, 0x20000)
    hexdump("dumps/f460_char.hex", 0x74040000, 0x40000)
    local regs = {}
    for i = 0, 15 do
      local v = 0
      local ok, x = pcall(function() return sp:read_u32(0x74000000 + i * 4) end)
      if ok and type(x) == "number" then v = x end
      regs[#regs + 1] = string.format("%02X=%08X", i * 4, v)
    end
    print("[p72] regs at f460: " .. table.concat(regs, " "))
  end
end

local hooked = pcall(function() emu.register_frame_done(tick, "p72") end)
if not hooked then hooked = pcall(function() emu.register_frame(tick, "p72") end) end
print("[p72] hook ok=" .. tostring(hooked))
