"""Find the function that contains an address: candidate prologues and their callers.

usage: ppcentry.py 0x8000aa10

Scans the 8 KB before the address for `stwu r1,-N(r1)` prologues (the PPC403 ABI frame
setup these handlers all use), then scans the whole image for `bl` to each candidate so the
real entry shows up as the one with callers.
"""
import sys
import capstone

PATH = r"D:/Rare Game/tools/mame0289/dumps/ram.bin"
md = capstone.Cs(capstone.CS_ARCH_PPC, capstone.CS_MODE_32 | capstone.CS_MODE_BIG_ENDIAN)
md.skipdata = True

addr = int(sys.argv[1], 16)
base = 0x80000000
off = addr - base
data = open(PATH, "rb").read(0x400000)

# 1. candidate prologues in the preceding 8 KB
start = max(0, off - 0x2000)
cands = []
for ins in md.disasm(data[start:off + 4], base + start):
    if ins.mnemonic == "stwu" and ins.op_str.startswith("r1,") and "(r1)" in ins.op_str:
        cands.append(ins.address)

print("prologue candidates before %08x: %s" % (addr, " ".join("%08x" % c for c in cands)))

# 2. callers of each candidate (whole image, linear sweep)
if cands:
    want = set(cands)
    calls = {c: [] for c in cands}
    for blk in range(0, len(data), 0x10000):
        chunk = data[blk:blk + 0x10000]
        b = base + blk
        for a, size, mn, ops in md.disasm_lite(chunk, b):
            if mn in ("bl", "bla"):
                try:
                    tgt = int(ops.strip(), 0)
                except ValueError:
                    continue
                if tgt in want:
                    calls[tgt].append(a)
    for c in cands:
        print("%08x: %d callers %s" % (c, len(calls[c]),
              " ".join("%08x" % a for a in calls[c][:8])))

# 3. the window itself, so a wrong pick is visible
print("--- %08x .. %08x ---" % (addr - 0x40, addr + 0x10))
for ins in md.disasm(data[off - 0x40:off + 0x10], addr - 0x40):
    print("  %08x  %-10s %s" % (ins.address, ins.mnemonic, ins.op_str))
