-- probe106.lua: find a headless route to the registers at 0x8004B4EC.
--
-- Read README.md first: it lists the probes and the five mistakes that already cost two of them
-- (register name and context, boot-only addresses, headless actions, invisible CG writes). This
-- probe's own results are summarised in §51 of tools/ghidra/boot-handshake.md.
--
-- Three questions at once:
--  1. what the Lua debug object actually exposes (earlier probes guessed wrong method names),
--  2. which write windows see traffic at all (the 0x7400/0x7800 taps were silent, so either the
--     accesses land in another space or the code path never runs),
--  3. whether a Lua-set breakpoint with a command action can save memory without a console.
--
-- Runs under: mame.exe thrilldgkk -video none -sound none -nowindow -debug -debugger none
--                                        -seconds_to_run 40 -autoboot_script probe106.lua

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

-- 1. what the debug object has
local dbg = cpu.debug
print("[p106] debug object: " .. tostring(dbg ~= nil))
if dbg then
  for _, name in ipairs({"bpset", "bp_set", "bpclear", "go", "step", "command", "execution_state",
                         "console_open", "bplist", "bpnum", "bpenable"}) do
    local ok, v = pcall(function() return dbg[name] end)
    print(string.format("[p106]   %-16s %s", name, tostring(ok and v ~= nil)))
  end
  local ok, res = pcall(function()
    return dbg:bpset(0x8004b4ec, "", "{ printf \"CAPLUA pc=%08x r1=%08x r15=%08x r30=%08x\\n\",pc,r1,r15,r30 ; save tools/mame0289/dumps/loop-table.bin,r30,0x1a4 ; save tools/mame0289/dumps/loop-frame.bin,r1,0x100 ; g }")
  end)
  print(string.format("[p106] bpset -> ok=%s res=%s", tostring(ok), tostring(res)))
end

-- 2. which windows see writes
local counts = { ["7400"] = 0, ["7800"] = 0, ["7d00"] = 0 }
local function tap(lo, hi, key)
  pcall(function()
    sp:install_write_tap(lo, hi, "tap" .. key, function(offset, data, mask)
      counts[key] = counts[key] + 1
    end)
  end)
end
tap(0x74000000, 0x7404ffff, "7400")
tap(0x78000000, 0x7800ffff, "7800")
tap(0x7d000000, 0x7d01ffff, "7d00")

local space_names = {}
for _, name in ipairs({"program", "data", "io", "opcodes", "cpu"}) do
  local ok, s = pcall(function() return cpu.spaces[name] end)
  space_names[#space_names + 1] = name .. "=" .. tostring(ok and s ~= nil)
end
print("[p106] maincpu spaces: " .. table.concat(space_names, " "))

local frames = 0
local function tick()
  frames = frames + 1
  if frames == 600 or frames == 1200 or frames == 1500 then
    print(string.format("[p106] f=%d writes 7400=%d 7800=%d 7d00=%d", frames,
      counts["7400"], counts["7800"], counts["7d00"]))
  end
end
emu.register_frame_done(tick, "p106")
