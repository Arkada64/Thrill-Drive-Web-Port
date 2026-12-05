-- probe173: follow the machine's PC/LR/R31 through the boot (uppercase state names, per probe172).
--
-- probe171 printed nil for every register because it asked for "pc"/"lr"; probe172 showed the
-- fields are PC/LR/R0..R31/TBL. This tracks the boot long enough to see whether the machine
-- reaches the ROM-board check at 0x800A8A38, whether it sits in the handshake wait at 0x800A8ADC,
-- and whether it ever reaches the init's post-check code 0x800022B4. It also samples the port
-- bytes the CPU would read (through the same program space) for reference.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe173.lua > run173.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local function get(name)
  local ok, v = pcall(function() return cpu.state[name].value end)
  if ok and v ~= nil then return v end
  return nil
end
local function hx(v) if v == nil then return "nil" end return string.format("%08X", v & 0xFFFFFFFF) end

local inWait, inCheck, inInit, sawTarget = 0, 0, 0, false
local frames = 0
local last = ""
emu.register_frame_done(function()
  frames = frames + 1
  local pc = get("PC")
  if pc then
    local p = pc & 0xFFFFFFFF
    if p >= 0x800A8AD0 and p <= 0x800A8AE4 then inWait = inWait + 1 end
    if p == 0x800A8A38 then inCheck = inCheck + 1 end
    if p == 0x800022B4 then sawTarget = true end
    if p == 0x80002214 then inInit = inInit + 1 end
    local s = string.format("%s lr=%s r31=%s r26=%s tbl=%s", hx(p), hx(get("LR")), hx(get("R31")), hx(get("R26")), hx(get("TBL")))
    if frames % 100 == 0 and s ~= last then
      print(string.format("[p173] f%d %s", frames, s))
      last = s
    end
  end
  if frames >= 6000 then
    print(string.format("[p173] done frames=%d wait_samples=%d check_frames=%d init_2214=%d target=%s",
      frames, inWait, inCheck, inInit, tostring(sawTarget)))
    print(string.format("[p173] port16 0x7D030000 = %04X", sp:read_u16(0x7D030000)))
    manager.machine:exit()
  end
end)
