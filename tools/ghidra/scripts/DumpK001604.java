// K001604 (0x74000000) map: instruction-level base tracking (with addis rX,r0,imm as lis)
// plus a decompiled-C pass that catches bases carried in structs/arguments as _DAT_74xxxxxx.
// @category Analysis
// @runtime Java

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.AddressSetView;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;

import java.io.File;
import java.io.PrintWriter;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class DumpK001604 extends GhidraScript {

    private static final long WIN_LO = 0x74000000L;
    private static final long WIN_HI = 0x74FFFFFFL;
    private static final Pattern IND = Pattern.compile("\\(r(\\d+)\\)");
    private static final Pattern REGONLY = Pattern.compile("^r(\\d+)$");
    private static final Pattern TOKEN = Pattern.compile("\\b_?(?:DAT|DAT_)(740[0-9a-f]{5})\\b");

    private final TreeMap<Long, int[]> ins = new TreeMap<>();          // addr -> {r,w}
    private final TreeMap<Long, String> insMnem = new TreeMap<>();
    private final TreeMap<Long, String> insFn = new TreeMap<>();
    private final Map<Integer, Long> regs = new HashMap<>();

    // decompiled-C token census per absolute address
    private final TreeMap<Long, int[]> cRefs = new TreeMap<>();        // {r,w}
    private final TreeMap<Long, String> cFns = new TreeMap<>();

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
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static int width(String mn) {
        if (mn.startsWith("lhz") || mn.startsWith("sth") || mn.startsWith("lha")) {
            return 2;
        }
        if (mn.startsWith("lbz") || mn.startsWith("stb")) {
            return 1;
        }
        if (mn.startsWith("lwz") || mn.startsWith("stw") || mn.startsWith("lwzu") || mn.startsWith("stwu")) {
            return 4;
        }
        return 0;
    }

    @Override
    public void run() throws Exception {
        String outPath = getScriptArgs().length > 0 ? getScriptArgs()[0]
            : System.getProperty("user.home") + "/k001604.txt";

        AddressSetView all = currentProgram.getMemory().getLoadedAndInitializedAddressSet();
        InstructionIterator it = currentProgram.getListing().getInstructions(all, true);
        Function cur = null;
        while (it.hasNext() && !monitor.isCancelled()) {
            Instruction i = it.next();
            String mn = i.getMnemonicString().toLowerCase();
            int n = i.getNumOperands();
            if (n == 0) {
                continue;
            }
            Function f = getFunctionContaining(i.getAddress());
            if (f != cur) {
                cur = f;
                regs.clear();
            }

            // ---- accesses through a tracked base ----
            String last = i.getDefaultOperandRepresentation(n - 1);
            Matcher m = IND.matcher(last);
            if (m.find() && (mn.startsWith("l") || mn.startsWith("st"))) {
                Long base = regs.get(Integer.parseInt(m.group(1)));
                if (base != null) {
                    Long d = num(last.substring(0, m.start()));
                    long a = (base + (d == null ? 0 : d)) & 0xFFFFFFFFL;
                    if (a >= WIN_LO && a <= WIN_HI) {
                        int[] c = ins.computeIfAbsent(a, k -> new int[2]);
                        if (mn.startsWith("st")) {
                            c[1]++;
                        } else {
                            c[0]++;
                        }
                        insMnem.put(a, mn + "/w" + width(mn) + (insMnem.containsKey(a) ? "," + insMnem.get(a) : ""));
                        if (cur != null) {
                            insFn.put(a, cur.getName() + (insFn.containsKey(a) ? "," + insFn.get(a) : ""));
                        }
                    }
                }
            }

            // ---- base register tracking ----
            String dstS = i.getDefaultOperandRepresentation(0);
            Matcher dm = REGONLY.matcher(dstS.trim());
            Integer dst = dm.matches() ? Integer.valueOf(dm.group(1)) : null;

            if (mn.equals("lis") || mn.equals("addis") || mn.equals("addi") || mn.equals("ori")) {
                if (dst != null) {
                    Long v = num(i.getDefaultOperandRepresentation(n - 1));
                    Long srcBase = null;
                    Integer srcReg = null;
                    if (n >= 3) {
                        Matcher sm = REGONLY.matcher(i.getDefaultOperandRepresentation(1).trim());
                        srcReg = sm.matches() ? Integer.valueOf(sm.group(1)) : null;
                    }
                    if (mn.equals("lis")) {
                        if (v != null) {
                            regs.put(dst, (v << 16) & 0xFFFFFFFFL);
                        } else {
                            regs.remove(dst);
                        }
                    } else if (srcReg != null && srcReg == 0) {
                        // addis rX,r0,imm / addi rX,r0,imm  ==  lis / li
                        if (v != null) {
                            long b = mn.equals("addis") ? (v << 16) & 0xFFFFFFFFL : v & 0xFFFFFFFFL;
                            if (mn.equals("ori")) {
                                regs.remove(dst);
                            } else {
                                regs.put(dst, b);
                            }
                        } else {
                            regs.remove(dst);
                        }
                    } else if (srcReg != null && v != null) {
                        srcBase = regs.get(srcReg);
                        if (srcBase != null) {
                            long nv = mn.equals("ori") ? (srcBase | v)
                                : mn.equals("addis") ? (srcBase + (v << 16)) : (srcBase + v);
                            regs.put(dst, nv & 0xFFFFFFFFL);
                        } else {
                            regs.remove(dst);
                        }
                    } else {
                        regs.remove(dst);
                    }
                }
            } else if (dst != null && !mn.startsWith("cmp") && !mn.startsWith("b") && !mn.startsWith("st")) {
                regs.remove(dst);
            }
            if (mn.equals("bl") || mn.equals("bla") || mn.equals("bctrl") || mn.equals("blrl")) {
                regs.clear();
            }
        }

        // ---- decompiled-C pass: find _DAT_74xxxxxx tokens and their direction ----
        DecompInterface dec = new DecompInterface();
        dec.openProgram(currentProgram);
        int fnCount = 0;
        for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
            if (monitor.isCancelled()) {
                break;
            }
            DecompileResults res = dec.decompileFunction(f, 60, monitor);
            if (res == null || !res.decompileCompleted()) {
                continue;
            }
            String c = res.getDecompiledFunction().getC();
            if (!c.contains("740")) {
                continue;
            }
            boolean any = false;
            for (String line : c.split("\n")) {
                Matcher tm = TOKEN.matcher(line);
                while (tm.find()) {
                    long a = Long.parseLong(tm.group(1), 16);
                    String rest = line.substring(tm.end()).trim();
                    boolean write = rest.startsWith("=") && !rest.startsWith("==");
                    int[] cnt = cRefs.computeIfAbsent(a, k -> new int[2]);
                    if (write) {
                        cnt[1]++;
                    } else {
                        cnt[0]++;
                    }
                    cFns.put(a, f.getName() + (cFns.containsKey(a) && !cFns.get(a).contains(f.getName())
                        ? "," + cFns.get(a) : ""));
                    any = true;
                }
            }
            if (any) {
                fnCount++;
            }
        }

        try (PrintWriter pw = new PrintWriter(new File(outPath))) {
            pw.printf("=== instruction-level: %d offsets, %d functions ===%n", ins.size(), insFn.size());
            pw.println("offset    addr        R  W  mnemonics                    functions");
            for (Map.Entry<Long, int[]> e : ins.entrySet()) {
                pw.printf("+0x%05x 0x%08x %2d %2d  %-28s %s%n", e.getKey() - WIN_LO, e.getKey(),
                    e.getValue()[0], e.getValue()[1], insMnem.get(e.getKey()), insFn.get(e.getKey()));
            }
            pw.printf("%n=== decompiled-C: %d offsets across %d functions ===%n", cRefs.size(), fnCount);
            pw.println("offset    addr        R  W  functions");
            for (Map.Entry<Long, int[]> e : cRefs.entrySet()) {
                pw.printf("+0x%05x 0x%08x %2d %2d  %s%n", e.getKey() - WIN_LO, e.getKey(),
                    e.getValue()[0], e.getValue()[1], cFns.get(e.getKey()));
            }
            pw.println();
            pw.println("=== union of offsets ===");
            TreeMap<Long, String> u = new TreeMap<>();
            for (Long a : ins.keySet()) {
                u.put(a, "ins");
            }
            for (Long a : cRefs.keySet()) {
                u.merge(a, "C", (x, y) -> x + "+" + y);
            }
            for (Map.Entry<Long, String> e : u.entrySet()) {
                pw.printf("%04x  %s%n", e.getKey() - WIN_LO, e.getValue());
            }
        }
        println("wrote " + outPath + " ins=" + ins.size() + " cref=" + cRefs.size());
    }
}
