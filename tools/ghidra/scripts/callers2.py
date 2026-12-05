"""List the call sites of a set of PPC addresses in a RAM image.

    python callers2.py dumps/ram.bin 0x80053958 0x80053b18 0x80050ce8 0x80050c1c
"""

import struct
import sys

path = sys.argv[1]
targets = {int(a, 16) for a in sys.argv[2:]}
data = open(path, "rb").read()
base = 0x80000000

hits = {t: [] for t in targets}
for off in range(0, len(data) - 4, 4):
    word = struct.unpack(">I", data[off:off + 4])[0]
    op = word >> 26
    if op != 18:  # b / bl
        continue
    li = word & 0x03FFFFFC
    if li & 0x02000000:
        li -= 0x04000000
    target = (base + off + li) & 0xFFFFFFFF
    if target in targets:
        kind = "bl" if word & 1 else "b "
        hits[target].append(f"{kind} {base + off:#010x}")

for t in sorted(targets):
    print(f"{t:#010x}: {len(hits[t])} -> {', '.join(hits[t][:12])}")
