-- probe96.lua: the EXT0 frame path (0x80000500 -> 0x8000202C), sampled on every frame.
--
-- 0x8000202C is:
--   80002030  lwz r3,0(r2)            ; [r2+0]
--   80002038  lwz r3,0(r3)            ; the word the 0x80002040 cmpi tests
--   80002044  lwz r4,0x30(r31)        ; the counter
--   80002050  addic r3,r4,1
--   80002054  bne 0x80002064          ; flag == 0 -> tail call 0x80006720, no counter write
--   80002064  stw r3,0x30(r31)        ; counter = counter + 1
--   80002070  mtcrf 1,r3 / bso cr7    ; CR7 = r3's low nibble, so the skip is bit 3 of the counter
--   800020a0..  cursor = [desc+0x18]; cursor += 2; [desc+0x18] = cursor; sth 2,0(cursor)
--
-- So the per-frame observables are: the flag at [[r2+0]], the counter at global+0x30, the gate
-- halfword at global+2, the descriptor's cursor at [[[r2+8]]+0x18], and the halfword the builder
-- appends at the old cursor. All of them are read here, every frame, with the raw shared-RAM head
-- and the DSP's PC/I0/I4 alongside so the host half and the far half are on one timeline.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 16
--                                        -autoboot_script probe96.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]
local dsp = mame.devices[":dsp1"]

local function u32(a)
  local ok, v = pcall(function() return sp:read_u32(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end
local function u16(a)
  local ok, v = pcall(function() return sp:read_u16(a & 0x7FFFFFFF) end)
  return ok and type(v) == "number" and v or 0
end
local function dreg(n)
  local ok, e = pcall(function() return dsp.state[n].value end)
  if ok and type(e) == "number" then return e end
  return 0
end
local function inram(a)
  return a >= 0x80000000 and a < 0x80400000
end

local LO, HI = 500, 800
local frames = 0

local function tick()
  frames = frames + 1
  if frames < LO or frames > HI then return end
  local r2 = 0x80247AA4
  local g = u32(r2 + 4)
  local flagptr = u32(r2 + 0)
  local flag = inram(flagptr) and u32(flagptr) or 0
  local descptr = u32(r2 + 8)
  local desc = inram(descptr) and u32(descptr) or 0
  local cursor = inram(desc) and u32(desc + 0x18) or 0
  local pre, at = 0, 0
  if cursor >= 0x78000000 and cursor <= 0x78010000 then
    at = u16(cursor)
    pre = u16(cursor - 2)
  end
  local head = string.format("%08X %08X %08X %08X", u32(0x78000000), u32(0x78000004),
    u32(0x78000008), u32(0x7800000c))
  print(string.format(
    "[p96] f=%d flag=%08X ctr=%08X gate=%04X ctr34=%08X desc=%08X cur=%08X w-2=%04X w=%04X head=%s dsp=%07X/%07X/%07X",
    frames, flag, u32(g + 0x30), u16(g + 0x02), u32(g + 0x34), desc, cursor, pre, at, head,
    dreg("PC"), dreg("I0"), dreg("I4")))
end
emu.register_frame_done(tick, "p96")
