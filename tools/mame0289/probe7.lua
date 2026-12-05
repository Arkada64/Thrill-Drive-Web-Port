local mame = manager.machine
local calls = 0
local stat = {}

local function msg(s) print("[p7] " .. tostring(s)) end

local function tap(name, lo, hi)
  stat[name] = { n = 0, head = {} }
  local sp = mame.devices[":maincpu"].spaces["program"]
  local ok, err = pcall(function()
    sp:install_write_tap(lo, hi, name, function(offset, data, mask)
      local e = stat[name]
      e.n = e.n + 1
      if #e.head < 10 then
        local pcv = 0
        pcall(function() pcv = mame.devices[":maincpu"].state["PC"].value end)
        e.head[#e.head + 1] = string.format("  %s w %08X = %08X mask=%08X pc=%08X", name, offset, data, mask, pcv)
      end
    end)
  end)
  msg(string.format("tap %-10s [%08X-%08X] ok=%s %s", name, lo, hi, tostring(ok), tostring(err)))
end

pcall(function()
  tap("comm", 0x780C0000, 0x780C000F)
  tap("shared", 0x78000000, 0x7800FFFF)
  tap("win7000", 0x70000000, 0x7000FFFF)
end)

emu.register_periodic(function()
  calls = calls + 1
  if calls == 300 then
    for name, e in pairs(stat) do
      msg(string.format("%s writes=%d", name, e.n))
      for _, line in ipairs(e.head) do msg(line) end
    end
  end
end)
msg("probe7 armed")
