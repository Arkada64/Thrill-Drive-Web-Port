-- probe30.lua: prove where the SHARC's first 256 program words come from.
--
-- `adsp21062_device::device_reset()` in BOOT_MODE_EPROM sets up DMA channel 6 as:
--
--   int_index = 0x20000 (program RAM), int_count = 0x100
--   ext_index = 0x400000 (external),     ext_count = 0x600
--   control   = 0x2a1   (16/48 packing)
--
-- and executes it, so the DSP boots itself by copying 0x100 words from external 0x400000 into
-- program RAM at 0x20000. On this board (`hornet_state::sharc_map`) DSP data address 0x0400000 is
-- the CG shared RAM the PowerPC reaches at 0x78000000-0x7800FFFF, so that RAM should hold the
-- loader.
--
-- This probe dumps both and compares them: if shared RAM's first 0x100 words equal program RAM's
-- first 0x100 words, the host staged the loader there and the reset released the DSP into it.
--
-- Runs under: mame -autoboot_script probe30.lua thrilldgkk -video none -sound none -nowindow
--                                                  -seconds_to_run 25

local mame = manager.machine
local cpu = mame.devices[":maincpu"]
local dsp = mame.devices[":dsp1"]
local sp = cpu.spaces["program"]
local prog = dsp.spaces["program"]

local frames = 0
local done = false
local sharedTapInstalled = "?"

local function writeWords(path, words)
  local f = assert(io.open(path, "wb"))
  for _, w in ipairs(words) do
    f:write(string.format("%08X", w))
  end
  f:close()
end

local function sample()
  -- PowerPC side: 0x78000000-0x7800FFFF, 32-bit words
  local shared = {}
  local okShared = pcall(function()
    for addr = 0x78000000, 0x7800FFFF, 4 do
      shared[#shared + 1] = sp:read_u32(addr)
    end
  end)

  -- SHARC side: first 0x100 program words. `read_qword` is not exposed to Lua, so read the raw
  -- bytes (8 per program word) and keep the high 32 bits of each.
  local progWords = {}
  local okProg = pcall(function()
    local bytes = prog:read_range(0x20000, 0x200FF, 8)
    for i = 1, #bytes, 8 do
      local hi = 0
      for j = 0, 3 do hi = hi * 256 + string.byte(bytes, i + j) end
      progWords[#progWords + 1] = hi
    end
  end)

  if not okShared then
    print("[p30] shared read failed")
    return
  end
  if not okProg or #progWords == 0 then
    local h = {}
    for i = 1, math.min(8, #shared) do h[#h + 1] = string.format("%08X", shared[i]) end
    print("[p30] prog read failed; shared head=" .. table.concat(h, " "))
    return
  end

  writeWords("dumps/p30_shared.txt", shared)
  writeWords("dumps/p30_prog256.txt", progWords)

  local matches = 0
  for i = 1, math.min(#shared, #progWords) do
    if shared[i] == progWords[i] and shared[i] ~= 0 then matches = matches + 1 end
  end

  local function head(t)
    local out = {}
    for i = 1, math.min(8, #t) do out[#out + 1] = string.format("%08X", t[i]) end
    return table.concat(out, " ")
  end

  local nonzeroShared, nonzeroProg = 0, 0
  for _, w in ipairs(shared) do if w ~= 0 then nonzeroShared = nonzeroShared + 1 end end
  for _, w in ipairs(progWords) do if w ~= 0 then nonzeroProg = nonzeroProg + 1 end end

  print(string.format("[p30] shared nonzero=%d of %d head=%s", nonzeroShared, #shared, head(shared)))
  print(string.format("[p30] prog   nonzero=%d of %d head=%s", nonzeroProg, #progWords, head(progWords)))
  print(string.format("[p30] identical nonzero words in first 0x100: %d", matches))
  print(string.format("[p30] shared tap installed at start: %s", sharedTapInstalled))
end

-- did the shared-range tap actually install last time? report it this time instead of guessing
local okTap, err = pcall(function()
  sp:install_write_tap(0x78000000, 0x7800FFFF, "p30shr", function(off, data, mask) return data end)
end)
sharedTapInstalled = tostring(okTap) .. (okTap and "" or (" (" .. tostring(err) .. ")"))

local function tick()
  frames = frames + 1
  if frames == 1200 and not done then
    done = true
    sample()
  end
end

local ok = pcall(function() emu.register_frame_done(tick, "p30") end)
if not ok then ok = pcall(function() emu.register_frame(tick, "p30") end) end
print("[p30] hook ok=" .. tostring(ok))
