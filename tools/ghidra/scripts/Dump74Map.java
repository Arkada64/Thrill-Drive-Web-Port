// Extract the K001604 (0x74000000) register/command map from the RAM-resident program.
// Tracks lis/addi/ori base registers and records every load/store that resolves into the window.
// @category Analysis
// @runtime Java

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.AddressSetView;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;

import java.io.File;
import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class Dump74Map extends GhidraScript {

    private static final long WIN_LO = 0x74000000L;
    private static final long WIN_HI = 0x74FFFFFFL;
    private static final Pattern IND = Pattern.compile("\\(r(\\d+)\\)");

    // absolute address -> summary
    private final TreeMap<Long, Hit> hits = new TreeMap<>();
    private final Map<Integer, Long> regs = new HashMap<>();

    private static class Hit {
        int reads, writes, count;
        String widths = "";
        String funcs = "";
        String mnems = "";
    }

    private static Long parseNum(String s) {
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
            long v;
            if (s.startsWith("0x") || s.startsWith("0X")) {
                v = Long.parseLong(s.substring(2), 16);
            } else {
                v = Long.parseLong(s);
            }
            return neg ? -v : v;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private int width(String mn) {
        if (mn.contains("fd") || mn.contains("fdu")) {
            return 8;
        }
        if (mn.startsWith("lhz") || mn.startsWith("sth") || mn.startsWith("lha") || mn.startsWith("lmw")
            || mn.startsWith("stmw")) {
            return mn.startsWith("lmw") || mn.startsWith("stmw") ? 0 : 2;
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
            : System.getProperty("user.home") + "/map74.txt";

        int funcs = 0;
        int sites = 0;

        for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
            if (monitor.isCancelled()) {
                break;
            }
            regs.clear();
            boolean touched = false;
            AddressSetView body = f.getBody();
            InstructionIterator it = currentProgram.getListing().getInstructions(body, true);
            while (it.hasNext()) {
                Instruction ins = it.next();
                String mn = ins.getMnemonicString().toLowerCase();

                // --- record accesses using currently known base registers ---
                int nOps = ins.getNumOperands();
                String last = nOps > 0 ? ins.getDefaultOperandRepresentation(nOps - 1) : "";
                Matcher m = IND.matcher(last);
                if (m.find() && (mn.startsWith("l") || mn.startsWith("st"))) {
                    Long base = regs.get(Integer.parseInt(m.group(1)));
                    if (base != null) {
                        String dispTxt = last.substring(0, m.start());
                        Long d = parseNum(dispTxt);
                        long disp = d == null ? 0 : d;
                        long abs = (base + disp) & 0xFFFFFFFFL;
                        if (abs >= WIN_LO && abs <= WIN_HI) {
                            Hit h = hits.computeIfAbsent(abs, k -> new Hit());
                            h.count++;
                            if (mn.startsWith("st")) {
                                h.writes++;
                            } else {
                                h.reads++;
                            }
                            String w = Integer.toString(width(mn));
                            if (!h.widths.contains(w)) {
                                h.widths += (h.widths.isEmpty() ? "" : "/") + w;
                            }
                            if (!h.mnems.contains(mn)) {
                                h.mnems += (h.mnems.isEmpty() ? "" : "/") + mn;
                            }
                            if (!h.funcs.contains(f.getName())) {
                                h.funcs += (h.funcs.isEmpty() ? "" : ",") + f.getName();
                            }
                            touched = true;
                            sites++;
                        }
                    }
                }

                // --- update tracked registers ---
                if (mn.equals("lis") || mn.equals("addi") || mn.equals("addis") || mn.equals("ori")) {
                    String dstS = ins.getDefaultOperandRepresentation(0);
                    Matcher dm = Pattern.compile("^r(\\d+)$").matcher(dstS.trim());
                    if (dm.matches()) {
                        int dst = Integer.parseInt(dm.group(1));
                        if (mn.equals("lis")) {
                            Long v = parseNum(ins.getDefaultOperandRepresentation(nOps - 1));
                            if (v != null) {
                                regs.put(dst, (v << 16) & 0xFFFFFFFFL);
                            } else {
                                regs.remove(dst);
                            }
                        } else if (nOps >= 3) {
                            String srcS = ins.getDefaultOperandRepresentation(1);
                            Matcher sm = Pattern.compile("^r(\\d+)$").matcher(srcS.trim());
                            Long v = parseNum(ins.getDefaultOperandRepresentation(2));
                            Long srcBase = sm.matches() ? regs.get(Integer.parseInt(sm.group(1))) : null;
                            if (srcBase != null && v != null) {
                                long nv = mn.equals("ori") ? (srcBase | v) : (srcBase + v);
                                regs.put(dst, nv & 0xFFFFFFFFL);
                            } else {
                                regs.remove(dst);
                            }
                        }
                    }
                } else {
                    // any other instruction writing r0..r31 invalidates that register
                    String dstS = nOps > 0 ? ins.getDefaultOperandRepresentation(0) : "";
                    Matcher dm = Pattern.compile("^r(\\d+)$").matcher(dstS.trim());
                    if (dm.matches() && !mn.startsWith("cmp") && !mn.startsWith("b")) {
                        regs.remove(Integer.parseInt(dm.group(1)));
                    }
                }
                if (mn.startsWith("b") || mn.equals("blr") || mn.equals("bctr")) {
                    regs.clear();
                }
            }
            if (touched) {
                funcs++;
            }
        }

        try (PrintWriter pw = new PrintWriter(new File(outPath))) {
            pw.printf("=== %d distinct offsets in 0x74000000 window, %d access sites, %d functions ===%n%n",
                hits.size(), sites, funcs);
            pw.println("offset      addr        n   R  W  widths  mnemonics                    functions");
            for (Map.Entry<Long, Hit> e : hits.entrySet()) {
                long a = e.getKey();
                Hit h = e.getValue();
                pw.printf("+0x%05x  0x%08x  %3d %3d %3d  %-7s %-28s %s%n",
                    a - WIN_LO, a, h.count, h.reads, h.writes, h.widths, h.mnems, h.funcs);
            }

            // offset-only histogram, for building the map
            pw.println();
            pw.println("=== offsets sorted, with direction ===");
            for (Map.Entry<Long, Hit> e : hits.entrySet()) {
                Hit h = e.getValue();
                String dir = h.writes > 0 && h.reads > 0 ? "RW" : (h.writes > 0 ? "W" : "R");
                pw.printf("%04x %s w=%s n=%d %s%n", e.getKey() - WIN_LO, dir, h.widths, h.count, h.funcs);
            }
        }
        println("wrote " + outPath + ": " + hits.size() + " offsets, " + sites + " sites, " + funcs + " functions");
    }
}
