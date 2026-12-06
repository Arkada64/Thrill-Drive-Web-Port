-- probe213: which exit the opcode-8 poll at 0x80002DF4 takes, and how its caller at 0x80005A40 ends.
--
-- probe212 tapped the poll's read call site (0x80002E24) and the upload's call site (0x80005A40): eight
-- hits each over 700 frames, i.e. one read per call, and every read saw 0x02480000 = 0x0FFFF03F with
-- 0x02480048 = 0. One read per call is not the 200-read wait loop, so the poll is leaving early. Its three
-- exits are distinguishable by instruction fetch: 0x80002E58 (r3 = 0, success), 0x80002E74 (r3 =
-- 0x20000000, timeout) and 0x80002E48 (return the mailbox status). The caller's split is 0x80005A64 (the
-- continuation after a zero return) and 0x80005B38 (the error exit that sets 7). Counting fetches of those
-- addresses says what actually happens, without depending on frame-boundary sampling.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe213.lua > run213.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]
local dm = manager.machine.devices[":dsp1"].spaces["data"]

local frames = 0
local counts = {}
local firsts = {}
local keys = {}

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end

local function word(addr)
  local ok, v = pcall(function() return dm:read_u32(addr) end)
  if ok then return v & 0xFFFFFFFF end
  return nil
end

local function tap(addr, name, onHit)
  local m = addr & 0x7FFFFFFF -- the space masks to 0x7FFFFFFF (see probe212)
  local ok, err = pcall(function()
    sp:install_read_tap(m, m + 3, name, function(offset, data, mask)
      if counts[name] == nil then
        counts[name] = 0
        firsts[name] = {}
        keys[#keys + 1] = name
      end
      counts[name] = counts[name] + 1
      if #firsts[name] < 4 then firsts[name][#firsts[name] + 1] = frames end
      if onHit then onHit() end
      return data
    end)
  end)
  print("[p213] tap " .. name .. ": " .. (ok and "installed" or ("failed: " .. tostring(err))))
end

tap(0x80003E34, "selftest")
tap(0x800022B4, "mainloop")
tap(0x80005A40, "call_38cc")
tap(0x80005A64, "caller_ok")
tap(0x80005B38, "caller_error")
tap(0x800038CC, "run_38cc")
tap(0x80002DF4, "poll_entry")
tap(0x80002E24, "poll_read", function()
  if counts["poll_read"] <= 12 then
    print(string.format("[p213] f%d poll read: 0x02480000=%s 0x02480048=%s",
      frames, word(0x02480000) and u32(word(0x02480000)) or "?",
      word(0x02480048) and u32(word(0x02480048)) or "?"))
  end
end)
tap(0x80002E58, "poll_ok")
tap(0x80002E74, "poll_timeout")
tap(0x80002E48, "poll_status_exit")
tap(0x80002E78, "poll_return")
tap(0x80002E6C, "poll_reset")

emu.register_frame_done(function()
  frames = frames + 1
  if frames >= 700 then
    for _, k in ipairs(keys) do
      local f = {}
      for _, v in ipairs(firsts[k]) do f[#f + 1] = tostring(v) end
      print(string.format("[p213] %-16s %6d hits, first frames %s", k, counts[k], table.concat(f, ",")))
    end
    manager.machine:exit()
  end
end)
