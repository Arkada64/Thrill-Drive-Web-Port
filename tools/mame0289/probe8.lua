-- probe8.lua: who writes the K001604 register block and the palette window?
-- Taps 0x74000000-0x740000FF (registers) and 0x74010000-0x7401FFFF (palette),
-- recording per-offset counts with the writing PC.
local mame = manager.machine
local regs, pal = {}, {}
local frames = 0
local palWrites = 0

local function msg(s) print("[p8] " .. tostring(s)) end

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
  local pc = pcval()
  if #e.pcs < (cap or 6) then
    e.pcs[#e.pcs + 1] = string.format("%08X", pc)
    e.datas[#e.datas + 1] = string.format("%08X/%X", data, mask)
  end
end

local sp = mame.devices[":maincpu"].spaces["program"]
local ok1, err1 = pcall(function()
  sp:install_write_tap(0x74000000, 0x740000FF, "reg", function(off, data, mask)
    record(regs, off, data, mask, 8)
  end)
end)
msg("tap reg ok=" .. tostring(ok1) .. " " .. tostring(err1))

local ok2, err2 = pcall(function()
  sp:install_write_tap(0x74010000, 0x7401FFFF, "pal", function(off, data, mask)
    palWrites = palWrites + 1
    record(pal, off, data, mask, 4)
  end)
end)
msg("tap pal ok=" .. tostring(ok2) .. " " .. tostring(err2))

local function report()
  msg("=== register block 0x74000000-0x740000FF ===")
  local keys = {}
  for k in pairs(regs) do keys[#keys + 1] = k end
  table.sort(keys)
  for _, off in ipairs(keys) do
    local e = regs[off]
    msg(string.format("+0x%02X writes=%d pc=%s data=%s", off, e.n,
      table.concat(e.pcs, ","), table.concat(e.datas, ",")))
  end
  msg("=== palette 0x74010000-0x7401FFFF ===")
  msg(string.format("total writes=%d distinct offsets=%d", palWrites, (function()
    local c = 0
    for _ in pairs(pal) do c = c + 1 end
    return c
  end)()))
  local pk = {}
  for k in pairs(pal) do pk[#pk + 1] = k end
  table.sort(pk)
  local shown = 0
  for _, off in ipairs(pk) do
    if shown < 24 then
      local e = pal[off]
      msg(string.format("pal +0x%05X writes=%d pc=%s data=%s", off, e.n,
        table.concat(e.pcs, ","), table.concat(e.datas, ",")))
      shown = shown + 1
    end
  end
end

emu.register_periodic(function()
  frames = frames + 1
  if frames == 600 or frames == 1800 then
    msg("--- frame " .. frames .. " ---")
    report()
  end
end)
msg("probe8 armed")
