"""Find code that stores into the Timekeeper NVRAM window (0x7D020000-0x7D021FFF).

The live write tap proved unreliable (taps installed over one another stop firing), so this
finds the store statically: disassemble the whole image, track `lis`/`addi`/`addic`/`ori`
values per register, and report every store whose effective address lands in the window.

usage: find_nvram_stores.py [dump] [--all]
  --all   also list stores anywhere in 0x7D000000-0x7D05FFFF (sysreg, sound, LAN)
"""
import sys
import capstone

BASE = 0x80000000
path = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else r"D:/Rare Game/tools/mame0289/dumps/ram.bin"
want_all = "--all" in sys.argv

data = open(path, "rb").read()
md = capstone.Cs(capstone.CS_ARCH_PPC, capstone.CS_MODE_32 | capstone.CS_MODE_BIG_ENDIAN)
md.detail = True

STORES = {"stb", "sth", "stw", "stbu", "sthu", "stwu", "stbx", "sthx", "stwx"}

known = {}          # reg id -> value, reset whenever we cannot follow control flow
hits = []


def decode(off):
    """One instruction at this word, or None.  Per-word decoding keeps the stream from
    desyncing on data, which a linear sweep does the first time it meets a jump table."""
    return next(md.disasm(data[off:off + 4], BASE + off), None)


for off in range(0, len(data) - 3, 4):
    ins = decode(off)
    if ins is None:
        known.clear()
        continue
    m = ins.mnemonic
    ops = ins.operands

    if m in ("lis", "addis") and len(ops) == 2 and ops[0].type == capstone.ppc.PPC_OP_REG \
            and ops[1].type == capstone.ppc.PPC_OP_IMM:
        known[ops[0].reg] = (ops[1].imm & 0xFFFF) << 16
        continue
    if m in ("li", "addi", "addic") and len(ops) == 3 and ops[0].type == capstone.ppc.PPC_OP_REG:
        src, imm = ops[1], ops[2]
        if src.type == capstone.ppc.PPC_OP_REG and imm.type == capstone.ppc.PPC_OP_IMM:
            if m == "li":
                known[ops[0].reg] = imm.imm & 0xFFFFFFFF
            elif src.reg in known:
                known[ops[0].reg] = (known[src.reg] + imm.imm) & 0xFFFFFFFF
            elif src.reg == 0:
                known[ops[0].reg] = imm.imm & 0xFFFFFFFF
            else:
                known.pop(ops[0].reg, None)
        continue
    if m == "ori" and len(ops) == 3 and ops[1].type == capstone.ppc.PPC_OP_REG \
            and ops[1].reg in known and ops[2].type == capstone.ppc.PPC_OP_IMM:
        known[ops[0].reg] = known[ops[1].reg] | ops[2].imm
        continue
    if m in STORES and len(ops) == 2 and ops[1].type == capstone.ppc.PPC_OP_MEM:
        mem = ops[1].mem
        if mem.base in known:
            ea = (known[mem.base] + mem.disp) & 0xFFFFFFFF
            lo, hi = (0x7D000000, 0x7D05FFFF) if want_all else (0x7D020000, 0x7D021FFF)
            if lo <= ea <= hi:
                hits.append((ins.address, m, ea, ins.op_str))
        continue

    # any instruction that writes a tracked register invalidates the value
    if ops and ops[0].type == capstone.ppc.PPC_OP_REG and m not in ("cmpwi", "cmplwi", "cmpw", "cmplw"):
        if not m.startswith(("cmp", "bt", "bf", "bc")):
            known.pop(ops[0].reg, None)

for addr, m, ea, text in hits:
    print("%08X  %-6s ea=%08X  %s" % (addr, m, ea, text))
print("# %d store(s)" % len(hits))
