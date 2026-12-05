"""Diagnostic: every load/store whose displacement could address K001604.

Prints the site, the base register, and where that register was last written, so an
unresolved base shows its origin.  Diagnostic only; the shipped census is DumpArgBase.java.
"""
import re
import capstone

PATH = r"D:/Rare Game/tools/mame0289/dumps/ram.bin"
md = capstone.Cs(capstone.CS_ARCH_PPC, capstone.CS_MODE_32 | capstone.CS_MODE_BIG_ENDIAN)
md.skipdata = True

# register file = 0x74000000 + n, so the biased displacement is 0x4070 + n
TARGET = {0x4070 + n: n for n in range(0, 0x100)}
MEM = re.compile(r"^(-?0x[0-9a-f]+|-?\d+)?\(r(\d+)\)$")

data = open(PATH, "rb").read(0x400000)
last = {}
rows = []


def runs(chunk, base):
    return md.disasm_lite(chunk, base)


for off in range(0, len(data), 0x10000):
    chunk = data[off:off + 0x10000]
    base = 0x80000000 + off
    for addr, size, mn, ops in md.disasm_lite(chunk, base):
        mn = mn.split(".")[0]
        parts = [o.strip() for o in ops.split(",")] if ops else []
        if mn in ("bl", "bla", "blr", "bctr", "b", "ba"):
            last.clear()
            continue
        if parts and mn.startswith(("l", "st")) and len(parts) >= 2:
            m = MEM.match(parts[-1])
            if m:
                disp = int(m.group(1), 0) if m.group(1) else 0
                if disp in TARGET:
                    rows.append((addr, mn, int(m.group(2)), disp, TARGET[disp], last.get(int(m.group(2)))))
        if parts and re.match(r"^r\d+$", parts[0]):
            last[int(parts[0][1:])] = (addr, "%s %s" % (mn, ops))

for addr, mn, rb, disp, n, origin in rows:
    o = "?" if origin is None else "%08x %s" % origin
    print("%08x  %-6s r%-2d disp %+5d -> off 0x%03x   base last set: %s" % (addr, mn, rb, disp, n, o))
print("total %d sites" % len(rows))
