import sys
import capstone

OFF = int(sys.argv[1], 16)
LEN = int(sys.argv[2], 16)
path = sys.argv[3] if len(sys.argv) > 3 else r"D:/Rare Game/tools/mame0289/dumps/ram.bin"
# Work RAM is dumped with its 0x80000000 mirror addresses; ROM dumps are taken at the real address
# they execute from on this board (bit 31 ignored, so handlers live at 0x7FF80000+).
BASE = int(sys.argv[4], 16) if len(sys.argv) > 4 else 0x80000000

data = open(path, "rb").read()
md = capstone.Cs(capstone.CS_ARCH_PPC, capstone.CS_MODE_32 | capstone.CS_MODE_BIG_ENDIAN)
md.detail = True
chunk = data[OFF:OFF + LEN]
for ins in md.disasm(chunk, BASE + OFF):
    ops = []
    try:
        for o in ins.operands:
            if o.type == capstone.ppc.PPC_OP_REG:
                ops.append(ins.reg_name(o.reg))
            elif o.type == capstone.ppc.PPC_OP_IMM:
                ops.append(hex(o.imm & 0xFFFFFFFF))
            elif o.type == capstone.ppc.PPC_OP_MEM:
                b = ins.reg_name(o.mem.base) if o.mem.base else ""
                ops.append("[%s%+d]" % (b, o.mem.disp))
            else:
                ops.append("?")
    except Exception:
        ops = ["?"]
    print("%08x  %-10s %s" % (ins.address, ins.mnemonic, ", ".join(ops)))
