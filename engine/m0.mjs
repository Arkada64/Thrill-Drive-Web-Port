/**
 * M0: run the game's own PowerPC code and show it reaching the boot PCs MAME was measured at.
 *
 * A mid-run RAM image has no valid call stack, so the entry point decides what can be run. Two
 * modes, each starting from values `tools/ghidra/boot-handshake.md` measured, and each reported
 * with exactly the start it used:
 *
 *   (default) stall   entry 0x800A7130, the poll loop itself. r29 = 0x7D002F80 was recovered from
 *                     the saved registers in `udelay`'s frame (`probe18`), and r1 = 0x803FFF10 is
 *                     the frame `probe25` measured the poll routine running in. sysreg port 2 reads
 *                     0xFF, so bit 3 is set and the loop falls into `udelay`, whose second-iteration
 *                     branch at 0x8000AA10 is where `probe18` saw the machine sitting.
 *
 *   --chain           entry 0x80002214, the return address `probe25` read off the stack: the
 *                     instruction after `bl 0x800A6F58`. This runs the fifteen init calls that
 *                     follow the wait and ends at 0x800022B0 / 0x800022B4. Port 2 reads 0xF7
 *                     (bit 3 low), which is the stub §6 says a port must provide.
 *
 * r2 = 0x80247AA4 is the value the image itself holds at 0x8000001C; r31 = 0x8007A120 is the boot
 * flag the init computes at 0x800021E4 (`li 0x00080000` / `addic -0x5EE0`).
 *
 *   node engine/m0.mjs           # stall at 0x8000AA10
 *   node engine/m0.mjs --chain   # through to 0x800022B4
 */

import { readFileSync } from 'node:fs';

import { PPC403 } from './ppc403.js';
import { Bus } from './bus.js';

const RAM = 'tools/mame0289/dumps/ram.bin';
const NVRAM_CABINET = 'tools/mame0289/nvram/thrilldgkk/m48t58';
const NVRAM_FACTORY = 'thrilldgkk/gk713ka_m48t58y.35d';

const args = process.argv.slice(2);
const mode = args.includes('--init') ? 'init' : args.includes('--chain') ? 'chain' : 'stall';
const cfg = {
  // The whole measured path: the init at 0x80002184 builds its own frame, calls 0x800A6F58 at
  // 0x80002210, the poll passes, the NVRAM gate accepts the cabinet image, and the fifteen init
  // calls run to 0x800022B0 / 0x800022B4. r1 on entry is 0x803FFF68 so the init's own `stwu -0x40`
  // leaves r1 = 0x803FFF28, the value probe25 measured at the poll call site.
  init: { entry: 0x80002184, target: 0x800022b4, r1: 0x803fff68, lr: 0xdeadbeef, ready: true },
  // The chain alone, entered at the measured return address; the init's frame is not built, which
  // is why frames above this point read as empty.
  chain: { entry: 0x80002214, target: 0x800022b4, r1: 0x803fff28, lr: 0xdeadbeef, ready: true },
  // The poll loop itself, with port 2 not ready: the measured stall.
  stall: { entry: 0x800a7130, target: 0x8000aa10, r1: 0x803fff10, lr: 0x80002214, ready: args.includes('--ready') },
}[mode];
const maxSteps = Number(process.env.M0_MAX || 40_000_000);

function loadNvram() {
  for (const [path, kind] of [[NVRAM_CABINET, 'cabinet'], [NVRAM_FACTORY, 'factory']]) {
    try {
      const b = readFileSync(path);
      console.log(`[m0] nvram: ${kind} image, ${b.length} bytes, ${path}`);
      return b;
    } catch {}
  }
  console.log('[m0] nvram: none (reads return 0)');
  return null;
}

const bus = new Bus({ ram: readFileSync(RAM), nvram: loadNvram(), ready: cfg.ready });
const cpu = new PPC403(bus);

cpu.pc = cfg.entry;
cpu.setR(1, cfg.r1);
cpu.setR(2, 0x80247aa4);
cpu.setR(29, 0x7d002f80);
cpu.setR(31, 0x8007a120);
cpu.lr = cfg.lr;

console.log(`[m0] mode ${mode}: entry 0x${cfg.entry.toString(16)} -> target 0x${cfg.target.toString(16)}`);
console.log(`[m0] port 2 = ${cfg.ready ? '0xEF (bit 4 low: releases the wait)' : '0xFF (bit 4 set: MAME\'s own value, probe162)'}`);

const watched = new Map([
  [0x8000aa10, 'udelay loop branch (the measured stall, probe18)'],
  [0x800a7140, 'poll: branch on bit 3'],
  [0x800a7144, 'poll: into udelay'],
  [0x800a715c, 'poll: exit'],
  [0x800a7164, 'NVRAM gate call'],
  [0x800a7198, 'gate passed -> LEDs'],
  [0x80002214, 'the measured return address'],
  [0x800022b0, 'main loop call'],
  [0x800022b4, 'main loop branch (target)'],
]);

const hits = new Map();
let hitTarget = false;
let error = null;
const RING = 24;
const ringPc = new Int32Array(RING), ringW = new Int32Array(RING), ringLr = new Int32Array(RING);
let ringN = 0;

const t0 = Date.now();
try {
  for (let i = 0; i < maxSteps; i++) {
    const pc = cpu.pc >>> 0;
    if (watched.has(pc)) {
      const n = (hits.get(pc) || 0) + 1;
      hits.set(pc, n);
      if (n <= 3) console.log(`[m0] step ${cpu.steps} pc=0x${pc.toString(16)}  ${watched.get(pc)}`);
      if (pc === cfg.target) { hitTarget = true; break; }
    }
    if ((i & 0xfffff) === 0 && i) console.log(`[m0] ... ${i} steps, pc=0x${pc.toString(16)}`);
    const slot = ringN % RING;
    ringPc[slot] = pc;
    ringW[slot] = bus.read32(pc);
    ringLr[slot] = cpu.lr;
    ringN += 1;
    cpu.step();
  }
} catch (e) {
  error = e;
}

const secs = Math.max(0.001, (Date.now() - t0) / 1000);
console.log('');
console.log(`[m0] steps ${cpu.steps} in ${secs.toFixed(1)}s (${(cpu.steps / secs / 1e6).toFixed(1)}M/s)`);
console.log(`[m0] pc=0x${(cpu.pc >>> 0).toString(16)}  lr=0x${(cpu.lr >>> 0).toString(16)}  r1=0x${cpu.r(1).toString(16)}`);
console.log(`[m0] watched hits: ${[...hits.entries()].map(([a, n]) => `0x${a.toString(16)}x${n}`).join(' ') || 'none'}`);
console.log(`[m0] sysreg port reads ${bus.reads7d00}, watchdog kicks ${bus.watchdogWrites}, LEDs 0x${bus.led.toString(16)}, CG comm 0x${bus.comm.toString(16)}`);
console.log(`[m0] unmapped reads: ${bus.top(bus.unmappedReads) || 'none'}`);
console.log(`[m0] unmapped writes: ${bus.top(bus.unmappedWrites) || 'none'}`);

if (error || !hitTarget) {
  console.log('[m0] last instructions (pc word lr):');
  for (let i = Math.max(0, ringN - RING); i < ringN; i++) {
    const s = i % RING;
    console.log(`   0x${(ringPc[s] >>> 0).toString(16).padStart(8, '0')}  ${(ringW[s] >>> 0).toString(16).padStart(8, '0')}  lr=0x${(ringLr[s] >>> 0).toString(16)}`);
  }
}
if (error) console.log(`[m0] STOPPED: ${error.message}`);
console.log(hitTarget && !error ? `[m0] REACHED 0x${cfg.target.toString(16)}` : `[m0] did not reach 0x${cfg.target.toString(16)}`);
