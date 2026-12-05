local mame = manager.machine
local calls = 0
local buckets = {}
local samples = 0
local function msg(s) print("[p5] " .. tostring(s)) end

emu.register_periodic(function()
  calls = calls + 1
  local d = mame.devices[":maincpu"]
  if d then
    local ok, v = pcall(function() return d.state["PC"].value end)
    if ok and v then
      samples = samples + 1
      local key = v - (v % 0x100)
      buckets[key] = (buckets[key] or 0) + 1
    end
  end
  if calls == 500 then
    local list = {}
    for k, n in pairs(buckets) do list[#list + 1] = { k, n } end
    table.sort(list, function(a, b) return a[1] < b[1] end)
    msg(string.format("samples=%d distinct_pages=%d", samples, #list))
    for _, e in ipairs(list) do
      msg(string.format("  page %08X  x%d", e[1], e[2]))
    end
    local dsp = mame.devices[":dsp1"]
    if dsp then msg(string.format("dsp1 PC=%08X", dsp.state["PC"].value)) end
  end
end)
msg("probe5 armed")
