// K001604 (0x74000000) access map.
//
// Four mechanisms, all resolved to absolute offsets before reporting:
//   1. literal bases built with lis/addis + addi/addic/ori, decoded from the raw 32-bit word
//      (so no disassembly-text quirks), including the `lis r0,hi; addic rX,r0,lo` idiom;
//   2. bases carried in r3..r10 (argument slots), collected per function and propagated
//      across the call graph by fixpoint;
//   3. bases carried in r14..r31 (callee-saved slots): a function may be entered with the
//      window base already sitting in a preserved register, or have it hoisted there for the
//      duration of a loop / a call.  Because the ABI preserves r14..r31 across calls, every
//      call site forwards the caller's r14..r31 to the callee's matching slot;
//   4. accesses whose base never resolves but whose displacement is the `+0x4070` register-file
//      bias are reported separately as DISP (displacement-implied) so they are never silently
//      dropped nor mixed into the exact counts.
//
// Reads and writes are counted separately; a site is also listed per slot so the owner of the
// base can be identified.
// @category Analysis
// @runtime Java

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;
import ghidra.program.model.scalar.Scalar;

import java.io.File;
import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class DumpArgBase extends GhidraScript {

    private static final long WIN_LO = 0x74000000L;
    private static final long WIN_HI = 0x74FFFFFFL;
    private static final long SEED_LO = 0x70000000L;
    private static final long SEED_HI = 0x75FFFFFFL;

    // displacement bias of the whole-register-file base: lis 0x7400 + addic -0x4070
    private static final long FILE_BIAS = 0x4070L;

    private static final Pattern IND = Pattern.compile("\\(r(\\d+)\\)");
    private static final Pattern REG = Pattern.compile("^r(\\d+)$");

    // ---------------- value lattice ----------------
    private static final class V {
        static final int CONST = 0;
        static final int SLOT = 1;
        static final int UNK = 2;
        final int kind;
        final long c;
        final int slot;     // 0..7 = r3..r10, 14..31 = r14..r31
        final long d;

        private V(int kind, long c, int slot, long d) {
            this.kind = kind;
            this.c = c;
            this.slot = slot;
            this.d = d;
        }

        static V ofConst(long v) {
            return new V(CONST, v & 0xFFFFFFFFL, -1, 0);
        }

        static V ofSlot(int s, long d) {
            return new V(SLOT, 0, s, d);
        }

        static final V UNKNOWN = new V(UNK, 0, -1, 0);
    }

    private static V add(V v, long k) {
        if (v.kind == V.CONST) {
            return V.ofConst(v.c + k);
        }
        if (v.kind == V.SLOT) {
            return V.ofSlot(v.slot, v.d + k);
        }
        return V.UNKNOWN;
    }

    private static String slotName(int s) {
        if (s < 8) {
            return "arg" + s + "(r" + (3 + s) + ")";
        }
        return "r" + s;
    }

    // ---------------- records ----------------
    private static final class Acc {
        final long fn;
        final int slot;         // >=0 slot-relative, -1 already absolute
        final long off;
        final boolean write;
        final int width;
        final String fnName;
        final String mn;
        final long insAddr;

        Acc(long fn, int slot, long off, boolean write, int width, String fnName, String mn,
                long insAddr) {
            this.fn = fn;
            this.slot = slot;
            this.off = off;
            this.write = write;
            this.width = width;
            this.fnName = fnName;
            this.mn = mn;
            this.insAddr = insAddr;
        }
    }

    private static final class Tr {
        final long fn;
        final long insAddr;
        final long callee;
        final int slot;
        final V v;

        Tr(long fn, long insAddr, long callee, int slot, V v) {
            this.fn = fn;
            this.insAddr = insAddr;
            this.callee = callee;
            this.slot = slot;
            this.v = v;
        }
    }

    private static final class Hit {
        int r;
        int w;
        final Set<Long> sites = new TreeSet<>();
        final Set<String> widths = new TreeSet<>();
        final Set<String> funcs = new TreeSet<>();
        final Set<String> mnems = new TreeSet<>();
        final Set<String> slots = new TreeSet<>();
        boolean litBased;
        boolean argBased;
        boolean regBased;
        boolean dispImplied;
    }

    private final List<Acc> accs = new ArrayList<>();
    private final List<Tr> trs = new ArrayList<>();

    // ---------------- helpers ----------------
    private static Long num(String s) {
        if (s == null) {
            return null;
        }
        s = s.trim();
        if (s.isEmpty()) {
            return null;
        }
        boolean neg = s.startsWith("-");
        if (neg) {
            s = s.substring(1);
        }
        try {
            long v = (s.startsWith("0x") || s.startsWith("0X"))
                ? Long.parseLong(s.substring(2), 16) : Long.parseLong(s);
            return neg ? -v : v;
        }
        catch (NumberFormatException e) {
            return null;
        }
    }

    private static Integer regOf(String s) {
        Matcher m = REG.matcher(s.trim());
        return m.matches() ? Integer.valueOf(m.group(1)) : null;
    }

    private static int width(String mn) {
        if (mn.startsWith("lmw") || mn.startsWith("stmw")) {
            return 0;
        }
        if (mn.startsWith("lhz") || mn.startsWith("sth") || mn.startsWith("lha")) {
            return 2;
        }
        if (mn.startsWith("lbz") || mn.startsWith("stb")) {
            return 1;
        }
        if (mn.startsWith("lwz") || mn.startsWith("stw")) {
            return 4;
        }
        return 0;
    }

    private static String region(long addr) {
        long o = addr - WIN_LO;
        if (o <= 0xFF) {
            return "REG ";
        }
        if (o >= 0x10000 && o <= 0x1FFFF) {
            return "PAL ";
        }
        if (o >= 0x20000 && o <= 0x3FFFF) {
            return "TILE";
        }
        if (o >= 0x40000 && o <= 0x7FFFF) {
            return "CHAR";
        }
        return "??? ";
    }

    private Long immAt(Instruction ins, int op) {
        if (op < 0 || op >= ins.getNumOperands()) {
            return null;
        }
        for (Object o : ins.getOpObjects(op)) {
            if (o instanceof Scalar) {
                return ((Scalar) o).getSignedValue();
            }
        }
        return null;
    }

    private long wordAt(Address a) {
        try {
            byte[] b = new byte[4];
            if (currentProgram.getMemory().getBytes(a, b) != 4) {
                return -1;
            }
            return ((b[0] & 0xFFL) << 24) | ((b[1] & 0xFFL) << 16) | ((b[2] & 0xFFL) << 8)
                | (b[3] & 0xFFL);
        }
        catch (Exception e) {
            return -1;
        }
    }

    // fold a load from a known absolute address when it holds a pointer into the register window
    private Long readPointer(long addr, int w) {
        if (w != 4) {
            return null;
        }
        try {
            byte[] b = new byte[4];
            if (currentProgram.getMemory().getBytes(toAddr(addr), b) != 4) {
                return null;
            }
            long v = ((b[0] & 0xFFL) << 24) | ((b[1] & 0xFFL) << 16) | ((b[2] & 0xFFL) << 8)
                | (b[3] & 0xFFL);
            return Long.valueOf(v);
        }
        catch (Exception e) {
            return null;
        }
    }

    private static boolean addBase(Map<Long, Map<Integer, Set<Long>>> m, long fn, int slot,
            long val) {
        Map<Integer, Set<Long>> bySlot = m.computeIfAbsent(fn, k -> new HashMap<>());
        Set<Long> s = bySlot.computeIfAbsent(slot, k -> new TreeSet<>());
        return s.add(val);
    }

    private static V val(Map<Integer, V> regs, int r) {
        V v = regs.get(r);
        return v == null ? V.UNKNOWN : v;
    }

    // immediate-form semantics, decided from the raw opcode so that no rendering quirk
    // (Ghidra printing addic as subic, mr as or, ...) can move an operand
    private static final int ADDIC = 12;
    private static final int ADDIC_DOT = 13;
    private static final int ADDI = 14;
    private static final int ADDIS = 15;
    private static final int SUBFIC = 8;
    private static final int ORI = 24;
    private static final int ORIS = 25;
    private static final int OP31 = 31;

    // ---------------- abstract interpretation of one function ----------------
    private void scanFunction(Function f) {
        long fEntry = f.getEntryPoint().getOffset();
        String fName = f.getName();
        Map<Integer, V> regs = new HashMap<>();
        for (int i = 0; i < 8; i++) {
            regs.put(3 + i, V.ofSlot(i, 0));      // incoming arguments
        }
        for (int i = 14; i <= 31; i++) {
            regs.put(i, V.ofSlot(i, 0));          // possible carried base, callee-saved
        }
        Map<Long, V> spill = new HashMap<>();

        InstructionIterator it = currentProgram.getListing().getInstructions(f.getBody(), true);
        while (it.hasNext() && !monitor.isCancelled()) {
            Instruction ins = it.next();
            String mn = ins.getMnemonicString().toLowerCase();
            if (mn.endsWith(".")) {
                mn = mn.substring(0, mn.length() - 1);
            }
            int n = ins.getNumOperands();
            if (n == 0) {
                continue;
            }
            long insAddr = ins.getAddress().getOffset();
            String lastS = ins.getDefaultOperandRepresentation(n - 1);
            Matcher mi = IND.matcher(lastS);
            boolean isLdSt = mn.startsWith("l") || mn.startsWith("st");

            // ---- memory accesses with a displacement ----
            if (isLdSt && mi.find()) {
                int baseReg = Integer.parseInt(mi.group(1));
                Long dd = num(lastS.substring(0, mi.start()));
                long disp = dd == null ? 0 : dd;
                boolean isWrite = mn.startsWith("st");
                int w = width(mn);
                V bv = val(regs, baseReg);
                if (bv.kind == V.SLOT) {
                    accs.add(new Acc(fEntry, bv.slot, bv.d + disp, isWrite, w, fName, mn, insAddr));
                }
                else if (bv.kind == V.CONST) {
                    long abs = (bv.c + disp) & 0xFFFFFFFFL;
                    if (abs >= WIN_LO && abs <= WIN_HI) {
                        accs.add(new Acc(fEntry, -1, abs, isWrite, w, fName, mn, insAddr));
                    }
                }

                V derefVal = null;
                if (!isWrite && bv.kind == V.CONST) {
                    long absAddr = (bv.c + disp) & 0xFFFFFFFFL;
                    Long dv = readPointer(absAddr, w);
                    if (dv != null && dv.longValue() >= SEED_LO && dv.longValue() <= SEED_HI) {
                        derefVal = V.ofConst(dv.longValue());
                    }
                }

                Integer o0 = regOf(ins.getDefaultOperandRepresentation(0));
                if (baseReg == 1) {
                    long slotKey = disp;
                    if (isWrite) {
                        V sv = o0 == null ? V.UNKNOWN : val(regs, o0);
                        spill.put(Long.valueOf(slotKey), sv);
                    }
                    else if (o0 != null) {
                        V sv = spill.get(Long.valueOf(slotKey));
                        regs.put(o0, sv == null ? V.UNKNOWN : sv);
                    }
                }
                else if (o0 != null && !isWrite) {
                    regs.put(o0, derefVal == null ? V.UNKNOWN : derefVal);
                }
                // update forms (lwzu/stwu/lbzu/...): the addressing register is rewritten
                if (mn.endsWith("u") && !mn.startsWith("stmw") && !mn.startsWith("lmw")) {
                    regs.put(baseReg, V.UNKNOWN);
                }
                continue;
            }

            // ---- memory accesses through an index register (lhzx/stwx/lhax/...) ----
            if (isLdSt && mi.find() == false && n >= 3 && ins.getDefaultOperandRepresentation(1)
                    .toLowerCase().contains("r")
                && (mn.endsWith("x") || mn.endsWith("ux"))) {
                Integer rA = regOf(ins.getDefaultOperandRepresentation(1));
                Integer rB = regOf(ins.getDefaultOperandRepresentation(2));
                if (rA != null && rB != null && rB.intValue() != 0) {
                    V a = val(regs, rA);
                    V b = val(regs, rB);
                    boolean isWrite = mn.startsWith("st");
                    int w = width(mn);
                    Integer o0 = regOf(ins.getDefaultOperandRepresentation(0));
                    if (b.kind == V.CONST) {
                        if (a.kind == V.SLOT) {
                            accs.add(new Acc(fEntry, a.slot, a.d + b.c, isWrite, w, fName, mn,
                                insAddr));
                        }
                        else if (a.kind == V.CONST) {
                            long abs = (a.c + b.c) & 0xFFFFFFFFL;
                            if (abs >= WIN_LO && abs <= WIN_HI) {
                                accs.add(new Acc(fEntry, -1, abs, isWrite, w, fName, mn, insAddr));
                            }
                        }
                    }
                    if (o0 != null && !isWrite) {
                        regs.put(o0, V.UNKNOWN);
                    }
                    if (mn.endsWith("ux")) {
                        regs.put(rA, V.UNKNOWN);
                    }
                    continue;
                }
            }

            // ---- calls ----
            if (mn.equals("bl") || mn.equals("bla") || mn.equals("bctrl") || mn.equals("blrl")) {
                if (mn.equals("bl") || mn.equals("bla")) {
                    Address[] fl = ins.getFlows();
                    if (fl != null && fl.length == 1) {
                        Function cf = getFunctionAt(fl[0]);
                        if (cf == null) {
                            cf = getFunctionContaining(fl[0]);
                        }
                        if (cf != null) {
                            long callee = cf.getEntryPoint().getOffset();
                            for (int i = 0; i < 8; i++) {
                                V v = regs.get(Integer.valueOf(3 + i));
                                if (v != null && v.kind != V.UNK) {
                                    trs.add(new Tr(fEntry, insAddr, callee, i, v));
                                }
                            }
                            // preserved registers reach the callee unchanged
                            for (int i = 14; i <= 31; i++) {
                                V v = regs.get(Integer.valueOf(i));
                                if (v != null && v.kind != V.UNK) {
                                    trs.add(new Tr(fEntry, insAddr, callee, i, v));
                                }
                            }
                        }
                    }
                }
                for (int i = 0; i <= 12; i++) {
                    regs.put(Integer.valueOf(i), V.UNKNOWN);
                }
                continue;
            }

            // ---- immediate / arithmetic forms, decoded from the word ----
            long w32 = wordAt(ins.getAddress());
            if (w32 >= 0) {
                int op = (int) ((w32 >> 26) & 0x3F);
                int rt = (int) ((w32 >> 21) & 31);
                int ra = (int) ((w32 >> 16) & 31);
                int rb = (int) ((w32 >> 11) & 31);
                int si = (short) (w32 & 0xFFFF);
                int ui = (int) (w32 & 0xFFFF);
                if (op == ADDI || op == ADDIS) {
                    // (RA|0) + EXTS(SI): ra 0 really does mean the constant zero here
                    long k = op == ADDIS ? ((long) si << 16) : si;
                    regs.put(rt, ra == 0 ? V.ofConst(k) : add(val(regs, ra), k));
                    continue;
                }
                if (op == ADDIC || op == ADDIC_DOT) {
                    // (RA) + EXTS(SI): no |0 folding, so `lis r0,hi; addic rX,r0,lo` is a
                    // 32-bit base and r0 must be read.  Sign only matters through RT.
                    regs.put(rt, add(val(regs, ra), si));
                    continue;
                }
                if (op == SUBFIC) {
                    V sv = val(regs, ra);
                    regs.put(rt, sv.kind == V.CONST ? V.ofConst(si - sv.c) : V.UNKNOWN);
                    continue;
                }
                if (op == ORI || op == ORIS) {
                    V sv = val(regs, ra);
                    long mask = op == ORIS ? ((long) ui << 16) : ui;
                    if (sv.kind == V.CONST) {
                        regs.put(rt, V.ofConst(sv.c | mask));
                    }
                    else {
                        regs.put(rt, sv.kind == V.SLOT ? sv : V.UNKNOWN);
                    }
                    continue;
                }
                if (op == OP31) {
                    int xo = (int) ((w32 >> 1) & 0x3FF);
                    if (xo == 444) {                       // or / mr
                        if (rb == ra) {
                            regs.put(rt, val(regs, ra));
                        }
                        else {
                            V x = val(regs, ra);
                            V y = val(regs, rb);
                            if (x.kind == V.CONST && y.kind == V.CONST) {
                                regs.put(rt, V.ofConst(x.c | y.c));
                            }
                            else {
                                regs.put(rt, V.UNKNOWN);
                            }
                        }
                        continue;
                    }
                    if (xo == 266) {                       // add
                        V x = val(regs, ra);
                        V y = val(regs, rb);
                        if (x.kind == V.CONST && y.kind == V.CONST) {
                            regs.put(rt, V.ofConst(x.c + y.c));
                            continue;
                        }
                    }
                }
            }

            // ---- anything else that writes a register clears its value ----
            Integer dst = regOf(ins.getDefaultOperandRepresentation(0));
            if (dst != null && !mn.startsWith("cmp") && !mn.startsWith("b")
                && !mn.startsWith("twi") && !mn.startsWith("mt")) {
                if (mn.startsWith("st")) {
                    continue;
                }
                regs.put(dst, V.UNKNOWN);
            }
        }
    }

    private static void record(TreeMap<Long, Hit> hits, long addr, Acc a, String mode) {
        Hit h = hits.computeIfAbsent(Long.valueOf(addr), k -> new Hit());
        if (a.write) {
            h.w++;
        }
        else {
            h.r++;
        }
        h.sites.add(Long.valueOf(a.insAddr));
        h.widths.add(Integer.toString(a.width));
        h.funcs.add(a.fnName);
        h.mnems.add(a.mn);
        if (a.slot >= 0) {
            h.slots.add(slotName(a.slot));
            if (a.slot < 8) {
                h.argBased = true;
            }
            else {
                h.regBased = true;
            }
        }
        else {
            h.slots.add("lit");
            h.litBased = true;
        }
        if (mode.equals("DISP")) {
            h.dispImplied = true;
        }
    }

    private static String mode(Hit h) {
        StringBuilder sb = new StringBuilder();
        if (h.litBased) {
            sb.append("LIT");
        }
        if (h.argBased) {
            sb.append(sb.length() > 0 ? "+" : "").append("ARG");
        }
        if (h.regBased) {
            sb.append(sb.length() > 0 ? "+" : "").append("REG");
        }
        if (h.dispImplied) {
            sb.append(sb.length() > 0 ? "+" : "").append("DISP");
        }
        return sb.toString();
    }

    @Override
    public void run() throws Exception {
        String outPath = getScriptArgs().length > 0 ? getScriptArgs()[0]
            : System.getProperty("user.home") + "/argbase.txt";

        int fnTotal = 0;
        for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
            if (monitor.isCancelled()) {
                break;
            }
            fnTotal++;
            scanFunction(f);
        }

        // fixpoint: propagate concrete bases through arguments and preserved registers
        Map<Long, Map<Integer, Set<Long>>> bases = new HashMap<>();
        boolean changed = true;
        int rounds = 0;
        while (changed && rounds++ < 80) {
            changed = false;
            for (Tr t : trs) {
                if (t.v.kind == V.CONST) {
                    if (t.v.c >= SEED_LO && t.v.c <= SEED_HI) {
                        changed |= addBase(bases, t.callee, t.slot, t.v.c);
                    }
                }
                else if (t.v.kind == V.SLOT) {
                    Map<Integer, Set<Long>> bySlot = bases.get(Long.valueOf(t.fn));
                    if (bySlot == null) {
                        continue;
                    }
                    Set<Long> s = bySlot.get(Integer.valueOf(t.v.slot));
                    if (s == null) {
                        continue;
                    }
                    for (Long b : new ArrayList<>(s)) {
                        changed |= addBase(bases, t.callee, t.slot,
                            (b.longValue() + t.v.d) & 0xFFFFFFFFL);
                    }
                }
            }
        }

        // resolve every recorded access
        TreeMap<Long, Hit> hits = new TreeMap<>();
        TreeMap<Long, Hit> dispHits = new TreeMap<>();
        int unresolved = 0;
        Map<String, Integer> unresolvedBySlot = new TreeMap<>();
        for (Acc a : accs) {
            if (a.slot < 0) {
                record(hits, a.off, a, "LIT");
                continue;
            }
            Map<Integer, Set<Long>> bySlot = bases.get(Long.valueOf(a.fn));
            Set<Long> s = bySlot == null ? null : bySlot.get(Integer.valueOf(a.slot));
            if (s != null && !s.isEmpty()) {
                boolean any = false;
                for (Long b : s) {
                    long abs = (b.longValue() + a.off) & 0xFFFFFFFFL;
                    if (abs >= WIN_LO && abs <= WIN_HI) {
                        record(hits, abs, a, "SLOT");
                        any = true;
                    }
                }
                if (any) {
                    continue;
                }
            }
            // base unknown: fall back to the displacement, which for this chip is biased by
            // exactly the file base (disp 0x4070+n == register n)
            if (a.off >= FILE_BIAS && a.off <= FILE_BIAS + 0xFF) {
                record(dispHits, WIN_LO + (a.off - FILE_BIAS), a, "DISP");
                continue;
            }
            unresolved++;
            String k = slotName(a.slot);
            unresolvedBySlot.merge(k, 1, Integer::sum);
        }

        try (PrintWriter pw = new PrintWriter(new File(outPath))) {
            pw.println("K001604 / 0x74000000 access map  (ram.bin)");
            pw.printf("functions scanned %d ; access records %d ; call transfers %d%n", fnTotal,
                accs.size(), trs.size());
            pw.printf(
                "unresolved and off-window slot accesses (not counted below): %d ; "
                    + "displacement-implied accesses: %d%n",
                unresolved, countAll(dispHits));
            int basePairs = 0;
            Map<Integer, Integer> pairsPerSlot = new TreeMap<>();
            for (Map<Integer, Set<Long>> m : bases.values()) {
                basePairs += m.size();
                for (Integer k : m.keySet()) {
                    pairsPerSlot.merge(k, 1, Integer::sum);
                }
            }
            pw.printf("function/slot pairs holding a concrete 0x74xxxxxx base: %d%n", basePairs);
            pw.print("  by slot:");
            for (Map.Entry<Integer, Integer> e : pairsPerSlot.entrySet()) {
                pw.printf(" %s=%d", slotName(e.getKey()), e.getValue());
            }
            pw.println();

            pw.println();
            pw.println("=== exact accesses (base resolved to a 0x74xxxxxx value) ===");
            pw.println("region offset   address     R   W  sites  w  mode        mnemonics             functions");
            for (Map.Entry<Long, Hit> e : hits.entrySet()) {
                long a = e.getKey().longValue();
                Hit h = e.getValue();
                pw.printf("%s 0x%05x 0x%08x %3d %3d %6d %2s %-11s %-21s %s%n", region(a),
                    a - WIN_LO, a, h.r, h.w, h.sites.size(), String.join("/", h.widths), mode(h),
                    String.join("/", h.mnems), String.join(",", h.funcs));
            }

            pw.println();
            pw.println("=== displacement-implied accesses (base unresolved; offset from disp-0x4070) ===");
            pw.println("region offset   address     R   W  sites  w  mnemonics   functions");
            for (Map.Entry<Long, Hit> e : dispHits.entrySet()) {
                long a = e.getKey().longValue();
                Hit h = e.getValue();
                pw.printf("%s 0x%05x 0x%08x %3d %3d %6d %2s %-11s %s%n", region(a), a - WIN_LO,
                    a, h.r, h.w, h.sites.size(), String.join("/", h.widths),
                    String.join("/", h.mnems), String.join(",", h.funcs));
            }

            pw.println();
            pw.println("=== direction summary per register (exact + displacement-implied) ===");
            pw.println("offset  exact R/W  disp R/W  direction");
            TreeMap<Long, int[]> sum = new TreeMap<>();
            for (Map.Entry<Long, Hit> e : hits.entrySet()) {
                int[] c = sum.computeIfAbsent(e.getKey(), k -> new int[4]);
                c[0] += e.getValue().r;
                c[1] += e.getValue().w;
            }
            for (Map.Entry<Long, Hit> e : dispHits.entrySet()) {
                int[] c = sum.computeIfAbsent(e.getKey(), k -> new int[4]);
                c[2] += e.getValue().r;
                c[3] += e.getValue().w;
            }
            for (Map.Entry<Long, int[]> e : sum.entrySet()) {
                long a = e.getKey().longValue();
                int[] c = e.getValue();
                int r = c[0] + c[2];
                int w = c[1] + c[3];
                if (region(a).equals("REG ") == false) {
                    continue;
                }
                pw.printf("0x%05x  %3d/%-3d  %3d/%-3d  %s%n", a - WIN_LO, c[0], c[1], c[2], c[3],
                    r == 0 ? "W" : (w == 0 ? "R" : "RW"));
            }

            pw.println();
            pw.println("=== region summary (exact) ===");
            pw.println("region offsets  reads  writes");
            TreeMap<String, int[]> reg = new TreeMap<>();
            for (Map.Entry<Long, Hit> e : hits.entrySet()) {
                String r = region(e.getKey().longValue());
                int[] c = reg.computeIfAbsent(r, k -> new int[3]);
                c[0]++;
                c[1] += e.getValue().r;
                c[2] += e.getValue().w;
            }
            for (Map.Entry<String, int[]> e : reg.entrySet()) {
                pw.printf("%s %7d %6d %7d%n", e.getKey(), e.getValue()[0], e.getValue()[1],
                    e.getValue()[2]);
            }

            pw.println();
            pw.println("=== gap check ===");
            long[] gaps = { 0x60L, 0x6CL };
            for (long g : gaps) {
                long a = WIN_LO + g;
                Hit h = hits.get(Long.valueOf(a));
                Hit d = dispHits.get(Long.valueOf(a));
                pw.printf("+0x%02x exact: %s%n", g, h == null ? "ABSENT"
                    : String.format("R=%d W=%d mode=%s %s", h.r, h.w, mode(h),
                        String.join(",", h.funcs)));
                pw.printf("+0x%02x disp-implied: %s%n", g, d == null ? "ABSENT"
                    : String.format("R=%d W=%d %s", d.r, d.w, String.join(",", d.funcs)));
            }
            int pal = 0;
            for (Long a : hits.keySet()) {
                if (region(a.longValue()).equals("PAL ")) {
                    pal++;
                }
            }
            int palD = 0;
            for (Long a : dispHits.keySet()) {
                if (region(a.longValue()).equals("PAL ")) {
                    palD++;
                }
            }
            pw.printf("palette window 0x74010000-0x7401ffff: %d exact offsets, %d disp-implied%n",
                pal, palD);

            pw.println();
            pw.println("=== sites for 0x60 / 0x6C / palette ===");
            for (Acc a : accs) {
                if (a.slot < 0) {
                    long abs = a.off;
                    if ((abs == WIN_LO + 0x60 || abs == WIN_LO + 0x6C)
                        || region(abs).equals("PAL ")) {
                        pw.printf("LIT 0x%08x  %s @0x%08x  %s/w%d  in %s%n", abs,
                            a.write ? "W" : "R", a.insAddr, a.mn, a.width, a.fnName);
                    }
                    continue;
                }
                Map<Integer, Set<Long>> bySlot = bases.get(Long.valueOf(a.fn));
                Set<Long> s = bySlot == null ? null : bySlot.get(Integer.valueOf(a.slot));
                if (s == null) {
                    continue;
                }
                for (Long b : s) {
                    long abs = (b.longValue() + a.off) & 0xFFFFFFFFL;
                    if (abs < WIN_LO || abs > WIN_HI) {
                        continue;
                    }
                    if ((abs == WIN_LO + 0x60 || abs == WIN_LO + 0x6C)
                        || region(abs).equals("PAL ")) {
                        pw.printf(
                            "SLOT 0x%08x  %s @0x%08x  %s/w%d  in %s (%s base 0x%08x +0x%x)%n", abs,
                            a.write ? "W" : "R", a.insAddr, a.mn, a.width, a.fnName,
                            slotName(a.slot), b.longValue(), a.off);
                    }
                }
            }

            pw.println();
            pw.println("=== reads at every register offset, with sites ===");
            pw.println("offset  R  site@function (base owner)");
            for (Map.Entry<Long, Hit> e : hits.entrySet()) {
                if (e.getValue().r == 0 || !region(e.getKey().longValue()).equals("REG ")) {
                    continue;
                }
                pw.printf("0x%05x %3d  %s  owners=%s%n", e.getKey().longValue() - WIN_LO,
                    e.getValue().r, String.join(",", e.getValue().mnems),
                    String.join(",", e.getValue().slots));
            }
            for (Map.Entry<Long, Hit> e : dispHits.entrySet()) {
                if (e.getValue().r == 0 || !region(e.getKey().longValue()).equals("REG ")) {
                    continue;
                }
                pw.printf("0x%05x %3d  %s  owners=%s (disp-implied)%n",
                    e.getKey().longValue() - WIN_LO, e.getValue().r,
                    String.join(",", e.getValue().mnems), String.join(",", e.getValue().slots));
            }

            pw.println();
            pw.println("=== unresolved slot accesses by owner ===");
            for (Map.Entry<String, Integer> e : unresolvedBySlot.entrySet()) {
                pw.printf("%s : %d%n", e.getKey(), e.getValue());
            }

            pw.println();
            pw.println("=== accesses at offsets 0x40..0x90 by slot (base resolution not required) ===");
            for (Acc a : accs) {
                if (a.slot < 0 || a.off < 0x40 || a.off > 0x90) {
                    continue;
                }
                Map<Integer, Set<Long>> bySlot0 = bases.get(Long.valueOf(a.fn));
                Set<Long> s = bySlot0 == null ? null : bySlot0.get(Integer.valueOf(a.slot));
                pw.printf("%s @0x%08x  %s %s/w%d  %s +0x%x  bases=%s%n", a.fnName, a.insAddr,
                    a.write ? "W" : "R", a.mn, a.width, slotName(a.slot), a.off,
                    s == null ? "unknown" : s.toString());
            }

            pw.println();
            pw.println("=== call sites that hand a window base to a callee ===");
            for (Tr t : trs) {
                if (t.v.kind != V.CONST || t.v.c < WIN_LO || t.v.c > SEED_HI) {
                    continue;
                }
                Function cf = getFunctionAt(toAddr(t.callee));
                pw.printf("0x%08x  -> %s(%s) base 0x%08x%n", t.insAddr,
                    cf == null ? ("0x" + Long.toHexString(t.callee)) : cf.getName(),
                    slotName(t.slot), t.v.c);
            }

            pw.println();
            pw.println("=== base-carrying functions and their offsets into the window ===");
            for (Map.Entry<Long, Map<Integer, Set<Long>>> e : bases.entrySet()) {
                Function f = getFunctionAt(toAddr(e.getKey().longValue()));
                pw.printf("%s @0x%08x%n", f == null ? "?" : f.getName(), e.getKey().longValue());
                for (Map.Entry<Integer, Set<Long>> ea : e.getValue().entrySet()) {
                    StringBuilder sb = new StringBuilder();
                    for (Long b : ea.getValue()) {
                        sb.append(String.format("0x%08x ", b.longValue()));
                    }
                    pw.printf("   %s = %s%n", slotName(ea.getKey()), sb.toString().trim());
                }
            }
        }
        println("wrote " + outPath + " exact=" + hits.size() + " disp=" + dispHits.size());
    }

    private static int countAll(Map<Long, Hit> m) {
        int t = 0;
        for (Hit h : m.values()) {
            t += h.r + h.w;
        }
        return t;
    }
}
