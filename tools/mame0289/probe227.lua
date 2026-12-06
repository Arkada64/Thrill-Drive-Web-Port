-- probe227: the DSP program dumped the way probe199 verified, and where the rest of it comes from.
--
-- probe29's 64 KB dump (dumps/p29_prog.bin) does not decode: 4,787 of its 8,192 words come out NOP and
-- the 0x20086 link test comes out garbage, because a read_range dump packs differently from the
-- word-by-word read_u64 that probe199 used. This repeats probe199's method over the whole application
-- window, 0x20000-0x2FFFF (0x10000 words, 8 little-endian bytes each), at four points, because the
-- window holds two different images: at frame 490 the loader with the bit-7 link test at 0x20086, and
-- by frame 560 the loaded application, which overwrites it (0x20086 becomes 0x60FE08000000, the word
-- probe215 read at 660). A page-by-page fill timeline shows the order.
--
--   dumps/p227-prog-0490.bin   stage 1: loader, 0x20086 = the link test
--   dumps/p227-prog-0560.bin   the copy in flight
--   dumps/p227-prog-0700.bin   stage 2: the application
--   dumps/p227-prog-2000.bin   stage 2, settled
--   dumps/p227-shared.txt      PPC view 0x78000000-0x7800BFFF (u32 hex), for source matching
--   dumps/p227-rom.txt         DSP data 0x3600000-0x3603FFFF (u32 hex), for source matching
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 60 \
--     -autoboot_script probe227.lua > run227.log 2>&1

local mame = manager.machine
local dsp = mame.devices[":dsp1"]
local prog = dsp.spaces["program"]
local dspace = dsp.spaces["data"]
local cpu = mame.devices[":maincpu"]
local pspace = cpu.spaces["program"]

local frame = 0

local PROG_BASE, PROG_END = 0x20000, 0x2FFFF
local PAGE = 0x400

local function reg(name)
  local ok, item = pcall(function() return dsp.state[name] end)
  if ok and item ~= nil then
    local ok2, v = pcall(function() return item.value end)
    if ok2 then return v & 0xFFFFFFFF end
  end
  return nil
end

local function fmt(v)
  if v == nil then return "?" end
  return string.format("%08X", v)
end

local function dmaStatus()
  local ok, v = pcall(function() return dspace:read_u16(0x37) end)
  if ok and type(v) == "number" then return v end
  return nil
end

local function regs()
  return string.format("pc=%s R8=%s I0=%s I1=%s I4=%s I15=%s dma=%s",
    fmt(reg("PC")), fmt(reg("R8")), fmt(reg("I0")), fmt(reg("I1")), fmt(reg("I4")), fmt(reg("I15")),
    dmaStatus() and string.format("%04X", dmaStatus()) or "?")
end

-- Nonzero words per 1,024-word page over the application window: which part of the image exists, when.
local function pages()
  local out = {}
  for p = 0, (PROG_END - PROG_BASE + 1) / PAGE - 1 do
    local nz = 0
    local base = PROG_BASE + p * PAGE
    for a = base, base + PAGE - 1 do
      if prog:read_u64(a) ~= 0 then nz = nz + 1 end
    end
    if nz > 0 then out[#out + 1] = string.format("%05X:%d", base, nz) end
  end
  return table.concat(out, " ")
end

local function writeProg(path)
  local f = assert(io.open(path, "wb"))
  local nz = 0
  for a = PROG_BASE, PROG_END do
    local word = prog:read_u64(a)
    if word ~= 0 then nz = nz + 1 end
    local bytes = {}
    for i = 0, 7 do
      bytes[#bytes + 1] = string.char(math.floor(word / 2 ^ (8 * i)) % 256)
    end
    f:write(table.concat(bytes))
  end
  f:close()
  print(string.format("[p227] wrote %s (nonzero=%d of %d)", path, nz, PROG_END - PROG_BASE + 1))
  for _, a in ipairs({ 0x20000, 0x2003C, 0x2007D, 0x20086, 0x2008E, 0x20096 }) do
    print(string.format("[p227]   word 0x%05X = 0x%012X", a, prog:read_u64(a)))
  end
end

local function writeShared(path)
  local f = assert(io.open(path, "wb"))
  for a = 0x78000000, 0x7800BFFF, 4 do
    local ok, v = pcall(function() return pspace:read_u32(a) end)
    f:write(string.format("%08X\n", ok and (v & 0xFFFFFFFF) or 0))
  end
  f:close()
  print("[p227] wrote " .. path)
end

local function writeRom(path)
  local f = assert(io.open(path, "wb"))
  local bad = 0
  for a = 0x3600000, 0x3603FFFF, 4 do
    local ok, v = pcall(function() return dspace:read_u32(a) end)
    if not ok then bad = bad + 1; v = 0 end
    f:write(string.format("%08X\n", v & 0xFFFFFFFF))
  end
  f:close()
  print(string.format("[p227] wrote %s (unreadable=%d)", path, bad))
end

-- page tables only where the image appears: probe28 sees 0 words at f400 and 13,488 by f700
local pageFrames = { 400, 460, 480, 490, 500, 510, 520, 540, 560, 600, 700, 1000, 2000 }
local pageSet = {}
for _, f in ipairs(pageFrames) do pageSet[f] = true end

emu.register_frame_done(function()
  frame = frame + 1

  if pageSet[frame] then
    local ok, s = pcall(pages)
    print(string.format("[p227] f%d %s pages: %s", frame, regs(), ok and s or ("page read failed: " .. tostring(s))))
  end

  -- every frame through the load window, the register trace that says who is moving the data
  if frame >= 460 and frame <= 560 and frame % 5 == 0 then
    print(string.format("[p227] f%d trace %s", frame, regs()))
  end

  if frame == 490 or frame == 560 or frame == 700 then
    local ok, err = pcall(writeProg, string.format("dumps/p227-prog-%04d.bin", frame))
    if not ok then print(string.format("[p227] f%d dump failed: %s", frame, tostring(err))) end
  end

  if frame == 2000 then
    local ok, err = pcall(writeProg, "dumps/p227-prog-2000.bin")
    if not ok then print("[p227] f2000 dump failed: " .. tostring(err)) end
    pcall(writeShared, "dumps/p227-shared.txt")
    pcall(writeRom, "dumps/p227-rom.txt")
    manager.machine:exit()
  end
end)
