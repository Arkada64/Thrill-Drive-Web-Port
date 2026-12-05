-- probe.lua: dump SHARC DSP code provenance candidates for thrilldgkk
-- Runs under: mame -autoboot_script probe.lua thrilldgkk
local mame = manager.machine
local calls = 0

local function msg(s) print("[probe] " .. tostring(s)) end

local function dump(tag, spname, start, len, path)
  local dev = mame.devices[tag]
  if not dev then msg("missing device " .. tag) return end
  local sp = dev.spaces[spname]
  if not sp then msg("missing space " .. tag .. "/" .. spname) return end
  local f = assert(io.open(path, "wb"))
  local CH = 4096
  local total = 0
  for a = start, start + len - 1, CH do
    local stop = math.min(a + CH - 1, start + len - 1)
    local ok, chunk = pcall(function() return sp:read_range(a, stop, 8) end)
    if not ok then
      msg("read failed " .. tag .. " " .. spname .. " @" .. string.format("%X", a) .. ": " .. tostring(chunk))
      f:close()
      return
    end
    f:write(chunk)
    total = total + (stop - a + 1)
  end
  f:close()
  msg(string.format("%s %-7s %08X +%X -> %s", tag, spname, start, total, path))
end

local function pc(tag)
  local dev = mame.devices[tag]
  if not dev then return end
  local ok, v = pcall(function() return dev.state["PC"].value end)
  if ok then msg(string.format("%s PC=%08X", tag, v)) else msg(tag .. " PC unavailable") end
end

local function inventory()
  for _, tag in ipairs({ ":maincpu", ":audiocpu", ":dsp1", ":dsp2", ":screen" }) do
    local dev = mame.devices[tag]
    if not dev then
      msg("device " .. tag .. " absent")
    else
      local names = {}
      for name in pairs(dev.spaces) do names[#names + 1] = name end
      table.sort(names)
      msg(tag .. " spaces=" .. table.concat(names, ","))
    end
  end
  local d = mame.devices[":dsp1"]
  if d then
    local names = {}
    for k in pairs(d.state) do names[#names + 1] = k end
    table.sort(names)
    msg("dsp1 state items: " .. table.concat(names, ","))
  end
end

local function snapshot(n)
  msg("=== snapshot " .. n .. " (periodic calls=" .. calls .. ") ===")
  pc(":dsp1"); pc(":dsp2")
  local s = string.format("dumps/s%d_", n)
  dump(":dsp1", "program", 0x20000, 0x10000, s .. "dsp1_prog.bin")
  dump(":dsp1", "data", 0x0400000, 0x20000, s .. "shared.bin")
  dump(":dsp1", "data", 0x0500000, 0x10000, s .. "dspsram.bin")
  dump(":dsp1", "data", 0x3600000, 0x200000, s .. "cgrom1.bin")
end

inventory()

local at = { [60] = 1, [240] = 2, [700] = 3 }
emu.register_periodic(function()
  calls = calls + 1
  local n = at[calls]
  if n then
    local ok, err = pcall(snapshot, n)
    if not ok then msg("snapshot error: " .. tostring(err)) end
  end
end)

pcall(function()
  emu.register_stop(function() msg("stopped after " .. calls .. " periodic calls") end)
end)
