-- probe205: what the CG board returns for the 0x0E/0x0F parameter commands, and whether that answer is
-- visible per frame or only by reading the DSP's own memory.
--
-- 0x80003E34, the 2D init's board self-test, writes a 32-bit address and value into the block at
-- 0x78000000 and reads the answer back through 0x8000614C/0x800061EC. Those put command 0x0F (write) or
-- 0x0E (read) in lane 3 and wait on 0x8000466C, and the test requires the read of address 0x03500000 to
-- return 0x1121A, of 0x03500002 a value with 0x400 in its high half, then round-trips a rotating pattern
-- over 0x03500000-0x035000FF. The engine cannot answer any of it, so this probe looks for the answers
-- three ways: the block's first 16 bytes and lane 3 at every frame boundary, a tap on every PPC access to
-- 0x78000000-0x7800000F (to catch the exchanges inside a frame), and the SHARC's own data space.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe205.lua > run205.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]
local dsp = manager.machine.devices[":dsp1"]

local frames = 0
local reads, writes = 0, 0

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end

local function pc() return cpu.state["PC"].value & 0xFFFFFFFF end

local function dpc()
  local ok, item = pcall(function() return dsp.state["PC"] end)
  if ok and item ~= nil then return item.value & 0xFFFFFFFF end
  return nil
end

-- What spaces does the SHARC expose at all? probe199 used spaces["program"] for the program dump.
local names = {}
for k in pairs(dsp.spaces) do names[#names + 1] = k end
table.sort(names)
print("[p205] :dsp1 spaces: " .. table.concat(names, ","))

local function spaceWord(spaceName, addr)
  local ok, space = pcall(function() return dsp.spaces[spaceName] end)
  if not ok or space == nil then return nil, "no " .. spaceName .. " space" end
  local ok2, v = pcall(function() return space:read_u32(addr) end)
  if ok2 then return v end
  return nil, spaceName .. " read failed"
end

-- Do PPC taps on the block fire at all? The lane-3 taps never did (probe195/196), the RAM ones did.
local function install(readTap)
  if readTap then
    local ok, err = pcall(function()
      sp:install_read_tap(0x78000000, 0x7800000f, "cgblock_r", function(offset, data, mask)
        reads = reads + 1
        if reads <= 60 then
          print(string.format("[p205] tap read  0x%08X = %08X pc=%08X", offset, data & 0xFFFFFFFF, pc()))
        end
        return data
      end)
    end)
    print("[p205] read tap 0x78000000-0x7800000F: " .. (ok and "installed" or ("failed: " .. tostring(err))))
  else
    local ok, err = pcall(function()
      sp:install_write_tap(0x78000000, 0x7800000f, "cgblock_w", function(offset, data, mask)
        writes = writes + 1
        if writes <= 60 then
          print(string.format("[p205] tap write 0x%08X <- %08X pc=%08X", offset, data & 0xFFFFFFFF, pc()))
        end
      end)
    end)
    print("[p205] write tap 0x78000000-0x7800000F: " .. (ok and "installed" or ("failed: " .. tostring(err))))
  end
end
install(true)
install(false)

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 525 and frames <= 600 then
    local b = {}
    for i = 0, 3 do
      local ok, v = pcall(function() return sp:read_u32(0x78000000 + 4 * i) end)
      b[i] = ok and u32(v) or "????"
    end
    local lane = "?"
    local ok, v = pcall(function() return sp:read_u32(0x780c0000) end)
    if ok then lane = u32(v) end
    local dm, dmWhy = spaceWord("data", 0x03500000)
    local dm2, _ = spaceWord("data", 0x03500004)
    local pm, pmWhy = spaceWord("program", 0x03500000)
    print(string.format("[p205] f%d pc=%08X lane3=%s block=%s %s %s %s | dm3500000=%s dm3500004=%s pm3500000=%s reads=%d writes=%d",
      frames, pc(), lane, b[0], b[1], b[2], b[3],
      dm and u32(dm) or ("(" .. tostring(dmWhy) .. ")"),
      dm2 and u32(dm2) or "?",
      pm and u32(pm) or ("(" .. tostring(pmWhy) .. ")"),
      reads, writes))
  end
  if frames == 610 then
    print(string.format("[p205] done: read taps %d, write taps %d", reads, writes))
    manager.machine:exit()
  end
end)
