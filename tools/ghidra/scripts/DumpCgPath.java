// Decompile the CG-board path: window users (0x7000/0x7800/0x780C) plus callers of the fill/verify helpers.
// @category Analysis
// @runtime Java

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;
import ghidra.program.model.scalar.Scalar;

import java.io.File;
import java.io.PrintWriter;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

public class DumpCgPath extends GhidraScript {

    private static final long[] WINDOW_HI = { 0x7000L, 0x7800L, 0x780CL };
    private static final long[] HELPERS = { 0x4b80L, 0x4ad0L, 0x494cL, 0x4c1cL, 0x232cL, 0x4778L };

    private Map<Function, String> why = new LinkedHashMap<>();

    @Override
    public void run() throws Exception {
        String outPath = getScriptArgs().length > 0 ? getScriptArgs()[0]
            : System.getProperty("user.home") + "/cgpath.txt";

        // A: any function that builds one of the CG window bases
        InstructionIterator it = currentProgram.getListing().getInstructions(true);
        while (it.hasNext() && !monitor.isCancelled()) {
            Instruction ins = it.next();
            for (int i = 0; i < ins.getNumOperands(); i++) {
                Object[] objs = ins.getOpObjects(i);
                if (objs.length != 1 || !(objs[0] instanceof Scalar)) {
                    continue;
                }
                long v = ((Scalar) objs[0]).getUnsignedValue();
                for (long hi : WINDOW_HI) {
                    if (v == hi || v == (hi << 16)) {
                        Function f = getFunctionContaining(ins.getAddress());
                        if (f != null) {
                            why.putIfAbsent(f, "window 0x" + Long.toHexString(hi));
                        }
                    }
                }
            }
        }

        // B: callers of the fill/verify helpers
        for (long h : HELPERS) {
            Address a = toAddr(h);
            Function helper = getFunctionAt(a);
            if (helper == null) {
                helper = getFunctionContaining(a);
            }
            if (helper == null) {
                println("helper not found at " + a);
                continue;
            }
            for (Function c : helper.getCallingFunctions(monitor)) {
                why.putIfAbsent(c, "calls " + helper.getName());
            }
        }

        DecompInterface dec = new DecompInterface();
        dec.openProgram(currentProgram);

        try (PrintWriter pw = new PrintWriter(new File(outPath))) {
            pw.printf("=== %d functions in the CG path ===%n", why.size());
            for (Map.Entry<Function, String> e : why.entrySet()) {
                Function f = e.getKey();
                Set<String> calls = new LinkedHashSet<>();
                for (Function g : f.getCalledFunctions(monitor)) {
                    calls.add(g.getName());
                }
                pw.printf("%-14s %s  (%s, %d bytes) calls: %s%n",
                    f.getName(), f.getEntryPoint(), e.getValue(),
                    f.getBody().getNumAddresses(), String.join(",", calls));
            }

            for (Map.Entry<Function, String> e : why.entrySet()) {
                Function f = e.getKey();
                pw.printf("%n######### %s @ %s (%s) #########%n",
                    f.getName(), f.getEntryPoint(), e.getValue());
                DecompileResults res = dec.decompileFunction(f, 90, monitor);
                if (res != null && res.decompileCompleted()) {
                    pw.print(res.getDecompiledFunction().getC());
                } else {
                    pw.println("// decompile failed");
                }
            }
        }
        println("wrote " + outPath + " with " + why.size() + " functions");
    }
}
