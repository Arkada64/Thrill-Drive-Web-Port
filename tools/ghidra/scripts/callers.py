"""List call sites of a target range, e.g. the routine that stores the NVRAM checksums.

usage: callers.py <lo-hex> <hi-hex> [dump]
"""
import sys
import capstone

lo = int(sys.argv[1], 16)
hi = int(sys.argv[2], 16)
path = sys.argv[3] if len(sys.argv) > 3 else r"D:/Rare Game/tools/mame0289/dumps/ram.bin"
BASE = 0x80000000

data = open(path, "rb").read()
md = capstone.Cs(capstone.CS_ARCH_PPC, capstone.CS_MODE_32 | capstone.CS_MODE_BIG_ENDIAN)
md.detail = True

hits = 0
for off in range(0, len(data) - 3, 4):
    ins = next(md.disasm(data[off:off + 4], BASE + off), None)
    if ins is None or ins.mnemonic not in ("bl", "b", "bctrl", "blrl"):
        continue
    if not ins.operands or ins.operands[0].type != capstone.ppc.PPC_OP_IMM:
        continue
    target = ins.operands[0].imm & 0xFFFFFFFF
    if lo <= target <= hi:
        print("%08X  %-5s -> %08X" % (ins.address, ins.mnemonic, target))
        hits += 1
print("# %d call site(s)" % hits)
