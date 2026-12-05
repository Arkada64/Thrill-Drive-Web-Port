// Trace the abstract interpreter over one function: print each instruction, its operands
// as Ghidra renders them, and the tracked value after the instruction executes.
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
import java.util.HashMap;
import java.util.Map;

public class ProbeFn extends GhidraScript {

    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = args[0];
        Address start = toAddr(Long.parseLong(args[1].replace("0x", ""), 16));
        int maxIns = args.length > 2 ? Integer.parseInt(args[2]) : 80;

        Function f = getFunctionAt(start);
        if (f == null) {
            f = getFunctionContaining(start);
        }

        try (PrintWriter pw = new PrintWriter(new File(outPath))) {
            pw.println("function: " + (f == null ? "?" : f.getName()) + " body=" + (f == null ? "?" : f.getBody()));
            InstructionIterator it = currentProgram.getListing().getInstructions(start, true);
            int n = 0;
            while (it.hasNext() && n < maxIns) {
                Instruction ins = it.next();
                n++;
                StringBuilder sb = new StringBuilder();
                sb.append(String.format("%08x  %-10s", ins.getAddress().getOffset(),
                    ins.getMnemonicString()));
                for (int k = 0; k < ins.getNumOperands(); k++) {
                    sb.append(String.format(" [%d]%s", k, ins.getDefaultOperandRepresentation(k)));
                    for (Object o : ins.getOpObjects(k)) {
                        if (o instanceof Scalar) {
                            sb.append(String.format(" <S:%d/%d>", ((Scalar) o).getSignedValue(),
                                ((Scalar) o).getUnsignedValue()));
                        }
                        else {
                            sb.append(" <").append(o.getClass().getSimpleName()).append(":").
                                append(o.toString()).append(">");
                        }
                    }
                }
                pw.println(sb.toString());
            }
        }
        println("wrote " + outPath);
    }
}
