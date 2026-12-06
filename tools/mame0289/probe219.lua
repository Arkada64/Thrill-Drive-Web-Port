-- probe219: the 4xx DCR space the guest's interrupt handler reads.
--
-- probe216/217 showed the 0x80000500 handler dispatching on the word it reads with `mfdcr r31,<exisr>` at
-- 0x80000528, which decodes to DCR 0x02 (not the 0x402 the 403's EXISR is often quoted at). This probe
-- dumps the whole DCR space once and then samples the two registers the boot writes (0x02 and 0x42) plus
-- the CG counter every frame, so the source register and its enable register can be named from MAME.
--
--   ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 120 \
--     -autoboot_script probe219.lua > run219.log 2>&1

local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]

local frames = 0
local dcr = nil
for _, name in ipairs({ "dcr", "DCR" }) do
  local ok, s = pcall(function() return cpu.spaces[name] end)
  if ok and s ~= nil then dcr = s; print("[p219] dcr space found as " .. name) end
end
print("[p219] dcr space " .. (dcr and "present" or "absent"))

local function u32(v) return string.format("%08X", v & 0xFFFFFFFF) end
local function mem(a) return sp:read_u32(a & 0x7FFFFFFF) & 0xFFFFFFFF end
local function dr(n) if not dcr then return nil end return dcr:read_u32(n) & 0xFFFFFFFF end

emu.register_frame_done(function()
  frames = frames + 1

  if frames == 640 and dcr then
    print("[p219] nonzero DCR registers:")
    for n = 0, 0x3FF do
      local v = dr(n)
      if v ~= 0 then print(string.format("[p219]   dcr 0x%03X = %s", n, u32(v))) end
    end
  end

  if frames >= 585 and frames <= 620 then
    print(string.format("[p219] f%d dcr02=%s dcr42=%s cg=%s msr=%s", frames,
      dr(0x02) and u32(dr(0x02)) or "-", dr(0x42) and u32(dr(0x42)) or "-",
      u32(mem(0x80250034)), u32(cpu.state["MSR"].value)))
  end

  if frames == 620 then manager.machine:exit() end
end)
