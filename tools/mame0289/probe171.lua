-- probe171: does the machine leave the board handshake at 0x800A8B6C with r31 = 0 or -1?
--
-- The engine's path through the handshake ends with r31 = 0xFFFFFFFF (the timeout arm), which makes
-- every socket flag fail and sends the boot to 0x800A9C70. probe169/170 showed a read tap on the
-- board port never fires (even for the script's own read), so this taps the routine's *fetch*
-- addresses instead and reports the registers the machine holds there. probe163/165 established
-- that such a tap fires on the first execution of a routine even though the 403's icache hides
-- later ones, so a hit is decisive and a miss is weak.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe171.lua > run171.log 2>&1

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function reg(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok and type(v) == "number" then return v end
  local ok2, v2 = pcall(function() return cpu.state[name] end)
  if ok2 and type(v2) == "number" then return v2 end
  return nil
end
local function h(v) if v == nil then return "nil" end return string.format("%08X", v & 0xFFFFFFFF) end

local seen = {}
local function makeTap(name, addr)
  local hits = 0
  local fn = function(offset, data, mask)
    hits = hits + 1
    local pc = reg("pc")
    if hits <= 4 then
      print(string.format("[p171] %s hit %d pc=%s lr=%s r26=%s r27=%s r29=%s r30=%s r31=%s cr=%s",
        name, hits, h(pc), h(reg("lr")), h(reg("r26")), h(reg("r27")), h(reg("r29")), h(reg("r30")), h(reg("r31")), h(reg("cr"))))
    end
    return data
  end
  pcall(function() sp:install_read_tap(addr, addr + 3, name, fn) end)
  seen[name] = function() return hits end
end

makeTap("handshake_exit", 0x000A8B6C)
makeTap("halt_routine",   0x000A9C70)
makeTap("board_check",    0x000A8A38)

local frames = 0
emu.register_frame_done(function()
  frames = frames + 1
  if frames % 200 == 0 then
    local parts = {}
    for k, f in pairs(seen) do parts[#parts + 1] = k .. "=" .. f() end
    table.sort(parts)
    print(string.format("[p171] f%d %s", frames, table.concat(parts, " ")))
  end
  if frames >= 2600 then
    local parts = {}
    for k, f in pairs(seen) do parts[#parts + 1] = k .. "=" .. f() end
    table.sort(parts)
    print(string.format("[p171] done %s", table.concat(parts, " ")))
    manager.machine:exit()
  end
end)
