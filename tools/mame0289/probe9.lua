-- probe9.lua: who READS the K001604 register block, and is the palette ever read?
-- Read taps on 0x74000000-0x740000FF and 0x74010000-0x7401FFFF, plus the matching write
-- taps, so a direction can be asserted from the same run.
local mame = manager.machine
local rdR, wrR, rdP, wrP = {}, {}, 0, 0
local frames = 0

local function msg(s) print("[p9] " .. tostring(s)) end

local function pcval()
  local ok, v = pcall(function() return mame.devices[":maincpu"].state["PC"].value end)
  if ok then return v end
  return 0
end

local function record(tbl, off, data, mask, cap)
  local e = tbl[off]
  if not e then
    e = { n = 0, pcs = {}, datas = {} }
    tbl[off] = e
  end
  e.n = e.n + 1
  if #e.pcs < (cap or 4) then
    e.pcs[#e.pcs + 1] = string.format("%08X", pcval())
    e.datas[#e.datas + 1] = string.format("%08X/%X", data, mask)
  end
end

local sp = mame.devices[":maincpu"].spaces["program"]
local ok, err = pcall(function()
  sp:install_read_tap(0x74000000, 0x740000FF, "regr", function(off, data, mask)
    record(rdR, off, data, mask, 4)
    return data
  end)
end)
msg("read tap reg ok=" .. tostring(ok) .. " " .. tostring(err))

ok, err = pcall(function()
  sp:install_write_tap(0x74000000, 0x740000FF, "regw", function(off, data, mask)
    record(wrR, off, data, mask, 4)
  end)
end)
msg("write tap reg ok=" .. tostring(ok) .. " " .. tostring(err))

ok, err = pcall(function()
  sp:install_read_tap(0x74010000, 0x7401FFFF, "palr", function(off, data, mask)
    rdP = rdP + 1
    return data
  end)
end)
msg("read tap pal ok=" .. tostring(ok) .. " " .. tostring(err))

ok, err = pcall(function()
  sp:install_write_tap(0x74010000, 0x7401FFFF, "palw", function(off, data, mask)
    wrP = wrP + 1
  end)
end)
msg("write tap pal ok=" .. tostring(ok) .. " " .. tostring(err))

local function report()
  msg("=== register block 0x74000000-0x740000FF ===")
  local keys = {}
  for k in pairs(rdR) do keys[k] = true end
  for k in pairs(wrR) do keys[k] = true end
  local list = {}
  for k in pairs(keys) do list[#list + 1] = k end
  table.sort(list)
  for _, off in ipairs(list) do
    local r, w = rdR[off], wrR[off]
    msg(string.format("+0x%02X reads=%d %s writes=%d %s", off,
      r and r.n or 0, r and ("pc=" .. table.concat(r.pcs, ",")) or "",
      w and w.n or 0, w and ("pc=" .. table.concat(w.pcs, ",")) or ""))
  end
  msg(string.format("palette reads=%d writes=%d", rdP, wrP))
end

emu.register_periodic(function()
  frames = frames + 1
  if frames == 600 or frames == 1800 then
    msg("--- frame " .. frames .. " ---")
    report()
  end
end)
msg("probe9 armed")
