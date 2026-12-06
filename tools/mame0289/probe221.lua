-- probe221: the CG mailbox bytes the per-frame handler waits on (see run221.log).
local cpu = manager.machine.devices[":maincpu"]
local sp = cpu.spaces["program"]
local frames = 0
local shown = 0
local function m8(a) return sp:read_u8(a & 0x7FFFFFFF) end
local function m32(a) return sp:read_u32(a & 0x7FFFFFFF) & 0xFFFFFFFF end
emu.register_periodic(function()
  if frames < 600 or frames > 610 or shown > 8 then return end
  local state = m32(0x80247AAC)
  local p = m32(state)
  shown = shown + 1
  print(string.format("[p221] state=%08X p=%08X want=%02X lane3=%02X lane0=%02X blockptr=%08X",
    state, p, m8(p + 0x24), m8(0x780C0003), m8(0x780C0000), m32(p + 0x18)))
end)
emu.register_frame_done(function() frames = frames + 1; if frames > 610 then manager.machine:exit() end end)
