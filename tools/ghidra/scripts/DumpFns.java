// Decompile an explicit list of functions (by entry address) into one file.
// @category Analysis
// @runtime Java

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;

import java.io.File;
import java.io.PrintWriter;

public class DumpFns extends GhidraScript {

    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = args[0];
        DecompInterface dec = new DecompInterface();
        dec.openProgram(currentProgram);

        try (PrintWriter pw = new PrintWriter(new File(outPath))) {
            for (int i = 1; i < args.length; i++) {
                String s = args[i].replace("0x", "");
                Address a = toAddr(Long.parseLong(s, 16));
                Function f = getFunctionAt(a);
                if (f == null) {
                    f = getFunctionContaining(a);
                }
                pw.printf("%n######### %s @ %s #########%n", f == null ? "?" : f.getName(), a);
                if (f == null) {
                    pw.println("// not a function");
                    continue;
                }
                DecompileResults res = dec.decompileFunction(f, 90, monitor);
                if (res != null && res.decompileCompleted()) {
                    pw.print(res.getDecompiledFunction().getC());
                } else {
                    pw.println("// decompile failed");
                }
            }
        }
        println("wrote " + outPath);
    }
}
