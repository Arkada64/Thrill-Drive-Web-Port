"""Map the application stage of the CG board's DSP image (probe227's frame-560+ dump).

Reads unidasm's text output for the dump and walks control flow from the bootstrap entry,
the vector slots and the code addresses held in the dispatch table at 0x28283, then lists
every instruction that touches one of the DSP's windows - immediately or through an
address register loaded with an immediate inside one of them.

Usage, from tools/mame0289 (dump and disassembly are local-only, see .gitignore):

    ./unidasm.exe dumps/p227-prog-2000.bin -arch sharc -basepc 0x20000 -norawbytes \\
        > dumps/_p2000.txt
    python dsp-map.py

The last section also lists, per window, the sites this scan cannot attribute: an address
register loaded from a packet in shared RAM (e.g. `I0 = R14`) has no static base.
"""

import re
import sys
from collections import OrderedDict

TXT = 'dumps/_p2000.txt'
BIN = 'dumps/p227-prog-2000.bin'
BASE, TOP = 0x20000, 0x30000

line_re = re.compile(r'^([0-9a-f]{5}): (.*)$')
imm = re.compile(r'0x([0-9a-fA-F]{6,9})\b')
reg_ld = re.compile(r'^(I\d|R\d+) = 0x([0-9a-fA-F]{6,9})$')
idx_store = re.compile(r'DM\(([^)]*)\) =')
idx_load = re.compile(r'= DM\(([^)]*)\)')

# DSP address map, from hornet_state::sharc_map (see boot-handshake.md 19.2 / 43.1)
WINDOWS = [
    ('BAR registers 0x2400000-0x247ffff', 0x2400000, 0x2480000),
    ('BAR 0x2480000-0x24fffff', 0x2480000, 0x2500000),
    ('BAR framebuffer 0x2500000-0x27fffff', 0x2500000, 0x2800000),
    ('CG ROM 0x3600000-0x363ffff', 0x3600000, 0x3640000),
    ('shared RAM 0x400000-0x41ffff', 0x400000, 0x420000),
    ('DSP private RAM 0x1400000-0x140ffff', 0x1400000, 0x1410000),
    ('comm 0x3400000-0x3400fff', 0x3400000, 0x3401000),
]

def window(v):
    for name, lo, hi in WINDOWS:
        if lo <= v < hi:
            return name
    return None

def load():
    insn = OrderedDict()
    with open(TXT, encoding='utf-8', errors='replace') as f:
        for raw in f:
            m = line_re.match(raw.rstrip('\r\n'))
            if m:
                insn[int(m.group(1), 16)] = ' '.join(m.group(2).split())
    blob = open(BIN, 'rb').read()

    def word(a):
        o = (a - BASE) * 8
        return int.from_bytes(blob[o:o + 8], 'little')

    return insn, word

def targets(t):
    return [int(h, 16) for h in imm.findall(t) if BASE <= int(h, 16) < TOP]

def terminal(t):
    if 'RTS' in t or 'RTI' in t:
        return True
    return bool(re.search(r'JUMP \(', t)) and ' IF ' not in t and '0x' not in t

def walk(insn, seeds):
    seen, work = set(), list(seeds)
    while work:
        a = work.pop()
        if a in seen or a not in insn:
            continue
        seen.add(a)
        t = insn[a]
        work.extend(targets(t))
        if not terminal(t) and a + 1 < TOP:
            work.append(a + 1)
    return seen

def main():
    insn, word = load()

    TABLE_LO, TABLE_N = 0x28283, 512
    entries = [word(TABLE_LO + i) for i in range(TABLE_N)]
    tg = [((v >> 16) & 0xFFFFFF) for v in entries]
    in_range = [t for t in tg if BASE + 0x40 <= t < TOP]
    handlers = sorted(set(in_range))

    code = walk(insn, list(handlers) + [0x20000, 0x20007, 0x2001c, 0x20020, 0x2004f]
                + list(range(0x20000, 0x200c0, 4)))

    print('dispatch table 0x28283: %d entries, %d in 0x20040-0x2ffff, %d distinct'
          % (TABLE_N, len(in_range), len(handlers)))
    print('reached code: %d words of %d' % (len(code), TOP - BASE))

    ranges, st, prev = [], None, None
    for a in sorted(code):
        if st is None:
            st = prev = a
        elif a == prev + 1:
            prev = a
        else:
            ranges.append((st, prev))
            st = prev = a
    if st is not None:
        ranges.append((st, prev))
    big = [(s, e) for s, e in ranges if e - s >= 7]
    print('code ranges >=8 words: %d, %d words'
          % (len(big), sum(e - s + 1 for s, e in big)))
    for s, e in big:
        print('  %05x-%05x %5d' % (s, e, e - s + 1))

    regs, rows = {}, []
    for a in sorted(insn):
        t = insn[a]
        m = reg_ld.match(t)
        if m:
            regs[m.group(1)] = int(m.group(2), 16)
        if a not in code:
            continue
        for rx, kind in ((idx_store, 'ST'), (idx_load, 'LD')):
            m = rx.search(t)
            if not m:
                continue
            reg = None
            for arg in [x.strip() for x in m.group(1).split(',')]:
                if re.match(r'^I\d$', arg):
                    reg = arg
            if reg and reg in regs and window(regs[reg]):
                rows.append((window(regs[reg]), kind, a,
                             '%s=%07x' % (reg, regs[reg]), t))
        for hx in imm.findall(t):
            v = int(hx, 16)
            if window(v):
                rows.append((window(v), 'IMM', a, '%07x' % v, t))

    for name, _, _ in WINDOWS:
        sel = [r for r in rows if r[0] == name]
        if not sel:
            continue
        print('\n=== %s : %d sites ===' % (name, len(sel)))
        for _, kind, a, reg, t in sel:
            print('%s %05x %s  %s' % (kind, a, reg, t))

if __name__ == '__main__':
    sys.exit(main())
