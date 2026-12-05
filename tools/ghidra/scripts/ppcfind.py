"""Find `bl` sites targeting an address, or `lis rX,imm` sites, with context.

usage: ppcfind.py bl 0x800540e4        # callers of that address
       ppcfind.py lis 0x7d01           # instructions that load that high half
"""
import sys
import capstone

PATH = r"D:/Rare Game/tools/mame0289/dumps/ram.bin"
md = capstone.Cs(capstone.CS_ARCH_PPC, capstone.CS_MODE_32 | capstone.CS_MODE_BIG_ENDIAN)
md.skipdata = True

kind = sys.argv[1]
want = int(sys.argv[2], 16)

insns = []
for off in range(0, 0xC0000, 0x10000):
    chunk = open(PATH, "rb").read(0x400000)[off:off + 0x10000]
    insns.extend(md.disasm_lite(chunk, 0x80000000 + off))

hits = []
for i, (addr, size, mn, ops) in enumerate(insns):
    if kind == "bl" and mn in ("bl", "bla"):
        try:
            tgt = int(ops.strip(), 0)
        except ValueError:
            continue
        if tgt == want:
            hits.append(i)
    elif kind == "lis" and mn == "lis":
        try:
            imm = int(ops.split(",")[1].strip(), 0)
        except (IndexError, ValueError):
            continue
        if imm == want:
            hits.append(i)

for i in hits:
    addr = insns[i][0]
    print("=== hit at %08x ===" % addr)
    for j in range(max(0, i - 10), min(len(insns), i + 11)):
        a, s, m, o = insns[j]
        print("  %s %08x  %-8s %s" % ("->" if j == i else "  ", a, m, o))
print("total %d hits" % len(hits))
