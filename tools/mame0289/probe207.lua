-- probe207: catch the 0x0E/0x0F parameter exchanges on the DSP side.
--
-- probe206 left the window at 0x03500000-0x035000FF byte-identical between frames 545 and 600, so the
-- host's 0x0F writes either do not reach that address or are served elsewhere. This taps the SHARC's data
-- space over the whole window and logs every access with the DSP's own PC, to see which address the board
-- reads and writes for command 0x0E/0x0F and whether a write lands where a later read finds it.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe207.lua > run207.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local dsp = manager.machine.devices[":dsp1"]
local dm = dsp.spaces["data"]

local frames = 0
local nread, nwrite = 0, 0

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end

local function dpc()
  local ok, item = pcall(function() return dsp.state["PC"] end)
  if ok and item ~= nil then return item.value & 0xFFFFFFFF end
  return 0
end

local function install()
  local ok, err = pcall(function()
    dm:install_read_tap(0x03500000, 0x035000FF, "dmwin_r", function(offset, data, mask)
      nread = nread + 1
      if nread <= 80 then
        print(string.format("[p207] f%d dm read  0x%08X = %s dsppc=%s", frames, offset, u32(data), u32(dpc())))
      end
      return data
    end)
  end)
  print("[p207] dm read tap: " .. (ok and "installed" or ("failed: " .. tostring(err))))
  local ok2, err2 = pcall(function()
    dm:install_write_tap(0x03500000, 0x035000FF, "dmwin_w", function(offset, data, mask)
      nwrite = nwrite + 1
      if nwrite <= 80 then
        print(string.format("[p207] f%d dm write 0x%08X <- %s dsppc=%s", frames, offset, u32(data), u32(dpc())))
      end
    end)
  end)
  print("[p207] dm write tap: " .. (ok2 and "installed" or ("failed: " .. tostring(err2))))
end
install()

-- Also watch the PPC's own parameter packet in the block, word by word, from the host side: a read tap
-- there never fired (probe205), so use the PC instead - the calls that build the packet are at 0x8000614C
-- (0x0F) and 0x800061EC (0x0E), and the value they hand back is in r3 after each returns.
emu.register_frame_done(function()
  frames = frames + 1
  if frames == 612 then
    print(string.format("[p207] done: dm reads %d, writes %d", nread, nwrite))
    manager.machine:exit()
  end
end)
