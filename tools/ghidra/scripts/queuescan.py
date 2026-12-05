"""Find the message queue that 0x8008A71C dispatches from, in a work-RAM dump.

The dispatcher computes its base as [r2+4] and then uses

    [base+0x100]  head index
    [base+0x104]  tail index
    [base+0x80]   array of 32 dword entries, index masked to 5 bits

so a dump taken while the machine is idle should contain a word pointing at a structure whose
head and tail are equal. This scans for exactly that, printing the pointer slot, the structure
and the neighbourhood so the state can be read off rather than assumed.

Usage: python queuesscan.py <ram dump> [limit]
"""

import struct
import sys

path = sys.argv[1]
limit = int(sys.argv[2]) if len(sys.argv) > 2 else 40

data = open(path, "rb").read()
n = len(data) // 4
words = struct.unpack(">%dI" % n, data[: n * 4])


def at(off):
    if off % 4 or off < 0 or off + 4 > len(data):
        return None
    return words[off // 4]


print("dump %s: %d bytes, %d words" % (path, len(data), n))

hits = 0
for i, w in enumerate(words):
    if not (0x80000000 <= w < 0x80400000) or (w & 3):
        continue
    base = w - 0x80000000
    head = at(base + 0x100)
    tail = at(base + 0x104)
    if head is None or tail is None or head != tail or head > 0x40:
        continue
    hits += 1
    if hits > limit:
        print("... more than %d hits, stopping" % limit)
        break
    print(
        "slot %06X -> base %08X (off %06X) head=tail=%d  [base]=%08X [base+4]=%08X [base+0x108]=%08X"
        % (i * 4, w, base, head, at(base) or 0, at(base + 4) or 0, at(base + 0x108) or 0)
    )
    entries = []
    for e in range(8):
        v = at(base + 0x80 + e * 4)
        if v:
            entries.append("%08X" % v)
    if entries:
        print("    first entries: " + " ".join(entries))

if not hits:
    print("no candidate queue structures found")
