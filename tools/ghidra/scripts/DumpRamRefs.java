// Decompile functions in the RAM image that build hardware window constants.
// @category Analysis
// @runtime Java

import ghidra.app.cmd.disassemble.DisassembleCommand;
import ghidra.app.cmd.function.CreateFunctionCmd;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;
import ghidra.program.model.scalar.Scalar;

import java.io.File;
import java.io.PrintWriter;
import java.util.LinkedHashSet;
import java.util.Set;

public class DumpRamRefs extends GhidraScript {

    private static final long[] HIGH = { 0x7800L, 0x7E00L, 0x7F00L, 0x7400L, 0x7D00L, 0x7000L, 0x780CL };

    @Override
    public void run() throws Exception {
        String outPath = getScriptArgs().length > 0 ? getScriptArgs()[0]
            : System.getProperty("user.home") + "/ram_refs.txt";

        long limit = 0x0C0000L;   // all RAM code sites found by the capstone sweep were below this
        DisassembleCommand cmd = new DisassembleCommand(
            new AddressSet(toAddr(0L), toAddr(limit)), null, true);
        cmd.applyTo(currentProgram, monitor);
        println("disassembly pass done");

        DecompInterface dec = new DecompInterface();
        dec.openProgram(currentProgram);

        Set<Function> cg = new LinkedHashSet<>();
        Set<Function> data = new LinkedHashSet<>();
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
                for (long hh : HIGH) {
                    if (v == hh || v == (hh << 16)) {
                        Function f = getFunctionContaining(ins.getAddress());
                        if (f == null) {
                            new CreateFunctionCmd(ins.getAddress()).applyTo(currentProgram, monitor);
                            f = getFunctionContaining(ins.getAddress());
                        }
                        if (f == null) {
                            continue;
                        }
                        hits.append(String.format("%s %-8s %-30s %s%n",
                            ins.getAddress(), ins.getMnemonicString(), ins.toString(), f.getName()));
                        if (hh == 0x7800L || hh == 0x780CL) {
                            cg.add(f);
                        } else if (hh == 0x7E00L || hh == 0x7F00L) {
                            data.add(f);
                        }
                    }
                }
            }
        }

        try (PrintWriter pw = new PrintWriter(new File(outPath))) {
            pw.println("=== window-constant sites ===");
            pw.print(hits);
            pw.printf("%n=== CG-board functions: %d | datarom/ROM functions: %d ===%n", cg.size(), data.size());
            for (String title : new String[] { "CG BOARD", "DATAROM / ROM" }) {
                Set<Function> set = title.startsWith("CG") ? cg : data;
                pw.printf("%n########## %s ##########%n", title);
                for (Function f : set) {
                    pw.printf("%n--------- %s @ %s (%d bytes) ---------%n",
                        f.getName(), f.getEntryPoint(), f.getBody().getNumAddresses());
                    DecompileResults res = dec.decompileFunction(f, 90, monitor);
                    if (res != null && res.decompileCompleted()) {
                        pw.println(res.getDecompiledFunction().getC());
                    } else {
                        pw.println("// decompile failed");
                    }
                }
            }
        }
        println("wrote " + outPath + " cg=" + cg.size() + " data=" + data.size());
    }
}
