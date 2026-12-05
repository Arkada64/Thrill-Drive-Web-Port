-- probe32.lua: find where the driver reads its input ports, and what each port holds.
--
-- probe31 tried to hold Coin 1 by calling `ioport_port:write(0x7F)` every frame, and the read-back
-- stayed 0xFF: MAME recomputes each port from the natural input state once per frame, so a Lua
-- write issued after frame_done is overwritten before the software sees it. The value therefore
-- has to be forced on the bus, the way probe27 forced the port-2 line - which needs the address
-- the driver actually reads.
--
-- This probe does no forcing at all. It lists every ioport device with its fields (masks and
-- names), then logs each distinct read in the I/O window 0x7D000000-0x7D0000FF with its offset,
-- mask and value, so the address the coin line lives at can be read off rather than guessed.
-- A port:write/read-back test is included to show concretely whether Lua writes survive.
--
-- Runs under: mame -autoboot_script probe32.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 20

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local seenRead, readOrder = {}, {}
local readHits = {}

local function hex(v, w) return string.format("%0" .. (w or 8) .. "X", (v or 0) & 0xFFFFFFFF) end

-- --- 1. every port, every field ---------------------------------------------------------
local tags = {}
for tag in pairs(mame.ioport.ports) do tags[#tags + 1] = tag end
table.sort(tags)

for _, tag in ipairs(tags) do
  local port = mame.ioport.ports[tag]
  local parts = {}
  local okf = pcall(function()
    for key, f in pairs(port.fields) do
      local okn, nm = pcall(function() return f.name end)
      local okm, mk = pcall(function() return f.mask end)
      parts[#parts + 1] = string.format("%s/%s(key=%s)", tostring(okn and nm or "?"),
        hex(okm and mk or 0, 4), tostring(key))
    end
  end)
  table.sort(parts)
  print(string.format("[p32] %s fields(%d): %s", tag, #parts, table.concat(parts, " ")))
  local okr, v = pcall(function() return port:read() end)
  print(string.format("[p32] %s read=%s", tag, okr and hex(v, 4) or "err"))
end

-- --- 2. does a Lua port write survive a read-back? --------------------------------------
local probeTag = nil
for _, tag in ipairs(tags) do
  if tag == ":IN2" then probeTag = tag end
end
if probeTag then
  local port = mame.ioport.ports[probeTag]
  local before = select(2, pcall(function() return port:read() end))
  local okw = pcall(function() port:write(0x7F) end)
  local after = select(2, pcall(function() return port:read() end))
  print(string.format("[p32] write test %s: write_ok=%s before=%s after=%s", probeTag,
    tostring(okw), hex(before, 4), hex(after, 4)))
end

-- --- 3. where are ports read? ----------------------------------------------------------
pcall(function()
  sp:install_read_tap(0x7D000000, 0x7D0000FF, "p32in", function(off, data, mask)
    local key = string.format("%02X", off & 0xFF)
    readHits[key] = (readHits[key] or 0) + 1
    if not seenRead[key] then
      seenRead[key] = true
      readOrder[#readOrder + 1] = string.format("%02X=%s&%s", off & 0xFF, hex(data, 4), hex(mask, 4))
      print(string.format("[p32] first read +%02X data=%s mask=%s f=%d", off & 0xFF, hex(data, 4), hex(mask, 4), frames))
    end
    return data
  end)
end)

-- Also check the classic hornet input window, in case the driver decodes it elsewhere.
pcall(function()
  sp:install_read_tap(0x780A0000, 0x780A00FF, "p32in2", function(off, data, mask)
    local key = string.format("A%02X", off & 0xFF)
    readHits[key] = (readHits[key] or 0) + 1
    if not seenRead[key] then
      seenRead[key] = true
      print(string.format("[p32] first read 0x780A00%02X data=%s mask=%s f=%d", off & 0xFF, hex(data, 4), hex(mask, 4), frames))
    end
    return data
  end)
end)

local function tick()
  frames = frames + 1
  if frames % 300 == 0 then
    local rc = {}
    for k, n in pairs(readHits) do rc[#rc + 1] = string.format("%s x%d", k, n) end
    table.sort(rc)
    print(string.format("[p32] f=%d reads so far: %s", frames, table.concat(rc, " ")))
  end
  if frames == 300 or frames == 600 or frames == 1000 then
    local vals = {}
    for _, tag in ipairs(tags) do
      local ok, v = pcall(function() return mame.ioport.ports[tag]:read() end)
      vals[#vals + 1] = tag .. "=" .. (ok and hex(v, 4) or "err")
    end
    print(string.format("[p32] f=%d %s", frames, table.concat(vals, " ")))
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p32") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p32") end) end
print("[p32] hook ok=" .. tostring(ok))

pcall(function()
  emu.register_stop(function()
    local parts = {}
    for k, n in pairs(readHits) do parts[#parts + 1] = string.format("%s x%d", k, n) end
    table.sort(parts)
    print("[p32] read counts: " .. table.concat(parts, " "))
    print("[p32] first values: " .. table.concat(readOrder, " "))
  end)
end)
