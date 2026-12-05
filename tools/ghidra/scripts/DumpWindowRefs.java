// Dump decompiled C for every function that builds a window address constant.
// @category Analysis
// @runtime Java

import ghidra.app.cmd.disassemble.DisassembleCommand;
import ghidra.app.cmd.function.CreateFunctionCmd;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;
import ghidra.program.model.scalar.Scalar;

import java.io.File;
import java.io.PrintWriter;
import java.util.LinkedHashSet;
import java.util.Set;

public class DumpWindowRefs extends GhidraScript {

    private static final long[] HIGH_HALVES = { 0x7F00L, 0x7900L, 0x7800L, 0x7400L, 0x7E00L, 0x790CL };

    // code ranges found by the capstone sweep, as logical addresses
    private static final long[][] CODE = {
        { 0x80000000L, 0x80000240L },
        { 0x80071CB0L, 0x8008E5A0L },
        { 0x801A830CL, 0x801F2B90L },
        { 0x801F9970L, 0x801FFFD0L },
    };

    @Override
    public void run() throws Exception {
        String outPath = getScriptArgs().length > 0 ? getScriptArgs()[0]
            : System.getProperty("user.home") + "/window_refs.txt";

        // make sure the code ranges are actually disassembled; analysis of a raw binary may skip them
        for (long[] r : CODE) {
            AddressSet set = new AddressSet(toAddr(r[0]), toAddr(r[1]));
            DisassembleCommand cmd = new DisassembleCommand(set, null, true);
            cmd.applyTo(currentProgram, monitor);
        }
        println("disassembly pass done");

        DecompInterface dec = new DecompInterface();
        dec.openProgram(currentProgram);

        Set<Function> funcs = new LinkedHashSet<>();
        StringBuilder hits = new StringBuilder();

        InstructionIterator it = currentProgram.getListing().getInstructions(true);
        while (it.hasNext() && !monitor.isCancelled()) {
            Instruction ins = it.next();
            for (int i = 0; i < ins.getNumOperands(); i++) {
                Object[] objs = ins.getOpObjects(i);
                if (objs.length != 1 || !(objs[0] instanceof Scalar)) {
                    continue;
                }
                long v = ((Scalar) objs[0]).getUnsignedValue();
                for (long hh : HIGH_HALVES) {
                    if (v == hh || v == (hh << 16)) {
                        Function f = getFunctionContaining(ins.getAddress());
                        if (f == null) {
                            CreateFunctionCmd mk = new CreateFunctionCmd(ins.getAddress());
                            mk.applyTo(currentProgram, monitor);
                            f = getFunctionContaining(ins.getAddress());
                        }
                        hits.append(String.format("%s  %-8s %-32s func=%s%n",
                            ins.getAddress(), ins.getMnemonicString(), ins.toString(),
                            f == null ? "<none>" : f.getName()));
                        if (f != null) {
                            funcs.add(f);
                        }
                    }
                }
            }
        }

        try (PrintWriter pw = new PrintWriter(new File(outPath))) {
            pw.println("=== instructions building window constants ===");
            pw.print(hits);
            pw.printf("%n=== %d distinct functions ===%n", funcs.size());
            for (Function f : funcs) {
                pw.printf("%n--------- %s @ %s (%d bytes) ---------%n",
                    f.getName(), f.getEntryPoint(), f.getBody().getNumAddresses());
                DecompileResults res = dec.decompileFunction(f, 90, monitor);
                if (res != null && res.decompileCompleted()) {
                    pw.println(res.getDecompiledFunction().getC());
                } else {
                    pw.println("// decompile failed: " + (res == null ? "null" : res.getErrorMessage()));
                }
            }
        }
        println("wrote " + outPath + " with " + funcs.size() + " functions");
    }
}
