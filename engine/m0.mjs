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
 *                     0xFF, so the loop falls into `udelay`, whose second-iteration branch at
 *                     0x8000AA10 is where `probe18` saw the machine sitting.
 *
 *                     The boot does not go through this loop: at 0x800A7098 it ORs the routine's
 *                     argument (r31 = 0x10, from 0x8000220C) with the same bit and branches
 *                     straight to 0x800A715C, so the measured 0xFF is never a wait there. The
 *                     later wait at 0x800A71D8 wants that bit **high**, which is why port 2 is the
 *                     measured 0xFF and not a forced 0xEF.
 *
 *   --chain           entry 0x80002214, the return address `probe25` read off the stack: the
 *                     instruction after `bl 0x800A6F58`. This runs the fifteen init calls that
 *                     follow the wait and ends at 0x800022B0 / 0x800022B4. Port 2 reads 0xEF:
 *                     `probe162` shows the poll's rotate and mask put byte bit **4** on CR7.SO, so
 *                     0xF7 ("bit 3 low", what §6 of the notes says) cannot release it.
 *
 * The boot sums two prgrom windows before it prints anything (0x800A8C44): 0x7E000000 holds
 * 713a04/713a05 interleaved and 0x7F000000 holds 713ab01, both byte-swapped per 16-bit half as
 * probe166 measured. Missing images make that self-test fail and the boot halts at 0x800A9C70.
 *
 * Diagnostics: M0_MAX (step budget), M0_AFTER=<n> (do not stop at the target - run n more steps into
 * the main loop), M0_RING (record the last 24 instructions), M0_WATCH=<n>
 * (log writes to GPR n), M0_CGLOG (the last CG mailbox exchanges), M0_WRITE=<addr> (the last byte stores to
 * one address, with the storing PC), M0_PROFILE (hot PCs), M0_DSPLOG (each list walk, with the mailbox
 * byte against the tag), M0_FILL (log calls into the memory-test fillers),
 * M0_SEND (log calls into the console flush at 0x80053E08), M0_STOP=<pc> / M0_STOP_N=<n> (stop on
 * the n-th execute of a PC and dump every GPR), M0_RAMDIFF (how RAM differs from the loaded image).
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
  // The whole measured path, started from the state probe163 measured at the init's own entry:
  // cr=48000F21 lr=80000820 r1=803FFFC0 r2=80247AA4 r6=80000004 r7=00000040, every other GPR zero.
  // Those values agree with probe25's stack read: r1 0x803FFFC0 - the init's 0x40 frame - the poll
  // routine's 0x70 frame = 0x803FFF10, the frame the machine had at the poll.
  init: {
    entry: 0x80002184, target: 0x800022b4, ready: false, lr: 0x80000820, cr: 0x48000f21,
    regs: { 1: 0x803fffc0, 2: 0x80247aa4, 6: 0x80000004, 7: 0x00000040 },
  },
  // The chain alone, entered at the measured return address; the init's frame is not built, which
  // is why frames above this point read as empty.
  chain: { entry: 0x80002214, target: 0x800022b4, r1: 0x803fff28, lr: 0xdeadbeef, ready: false },
  // The poll loop itself, with port 2 not ready: the measured stall.
  stall: { entry: 0x800a7130, target: 0x8000aa10, r1: 0x803fff10, lr: 0x80002214, ready: args.includes('--ready') },
}[mode];
const maxSteps = Number(process.env.M0_MAX || 40_000_000);
// M0_AFTER: keep running past the target, so the main loop itself can be executed. The target PC is
// inside that loop, so the budget is taken from the *first* hit rather than extended on every pass.
const afterTarget = Number(process.env.M0_AFTER || 0);
let afterUntil = 0;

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

/**
 * The prgrom windows the boot's self-test sums, in the order probe166 measured from MAME: the
 * board byte-swaps each 16-bit half of the dump, and 0x7E000000 interleaves 713a04/713a05 as
 * 32-bit words. Without them both windows read zero and the boot takes its fatal path at 0x800A9C70.
 */
function loadPrgrom() {
  const paths = ['thrilldgkk/713a04.16t', 'thrilldgkk/713a05.14t', 'thrilldgkk/713ab01.27p'];
  try {
    const [a, b, c] = paths.map((p) => readFileSync(p));
    const low = new Uint8Array(0x400000);
    for (let i = 0; i < 0x200000; i += 2) {
      low[2 * i] = a[i + 1]; low[2 * i + 1] = a[i];
      low[2 * i + 2] = b[i + 1]; low[2 * i + 3] = b[i];
    }
    const high = new Uint8Array(0x200000);
    for (let i = 0; i < 0x200000; i += 2) { high[i] = c[i + 1]; high[i + 1] = c[i]; }
    console.log('[m0] prgrom: 713a04+713a05 interleaved at 0x7E000000, 713ab01 at 0x7F000000');
    return { low, high };
  } catch {
    console.log('[m0] prgrom: none (0x7E000000/0x7F000000 read zero; the ROM self-test cannot pass)');
    return null;
  }
}

const ramImage = readFileSync(RAM);
const bus = new Bus({ ram: ramImage, nvram: loadNvram(), ready: cfg.ready, prgrom: loadPrgrom() });
const cpu = new PPC403(bus);
// The ROM-board status nibble advances with the timebase (probe174), so the bus needs the clock.
bus.timebase = () => cpu.tb;
// The board's CG interrupt runs at one per frame: MAME's timebase advances 547,840 ticks between two of them
// and the main loop's own counter at 0x80250034 steps by exactly one per frame (probe217/218). The source is
// armed when the guest enters the main loop, which is also where MAME's first interrupt lands (frame 591,
// the loop's first frame); until then the video is not up and EXISR reads zero.
const FRAME_TICKS = 547840;
const CG_IRQ = 0x10;
let irqArmed = false;
let nextIrq = 0;
let irqRaised = 0;
bus.cgIrqAck = () => cpu.ackExternal(CG_IRQ);
// M0_CGLOG: keep the last exchanges the guest makes through the CG mailbox (0x780C0003), with the byte it
// wrote and the answer the model stored, to see which exchange a guest poll is stuck on.
const cgLog = process.env.M0_CGLOG ? [] : null;
if (cgLog) bus.onCgWrite = (v, answer) => { cgLog.push([cpu.steps, v, answer]); if (cgLog.length > 24) cgLog.shift(); };
// M0_WRITE=<addr>: keep the last byte stores to one address, with the storing PC - to find which code sets
// a flag or tag that a guest poll compares against.
const writeAddr = process.env.M0_WRITE ? Number(process.env.M0_WRITE) : null;
const writeLog = [];
if (writeAddr !== null) {
  const storeByte = bus.write8.bind(bus);
  bus.write8 = (a, v) => {
    if (a === writeAddr) { writeLog.push([cpu.steps, cpu.pc >>> 0, v & 0xff]); if (writeLog.length > 16) writeLog.shift(); }
    return storeByte(a, v);
  };
}

cpu.pc = cfg.entry;
// EVPR is part of the state the reset stub installs, not something the init sets: at 0x80000088-0x80000090 the
// stub computes the image's own base and writes 0x80000000 to SPR 982, and MAME reads EVPR = 0x80000000 in the
// main loop (probe217). Every mode below enters after that stub, so it is seeded like cr and lr.
cpu.evpr = 0x80000000;
for (const [i, v] of Object.entries(cfg.regs || {})) cpu.setR(Number(i), v);
if (cfg.cr !== undefined) cpu.cr = cfg.cr >>> 0;
cpu.lr = cfg.lr;
if (mode === 'stall') {
  cpu.setR(1, cfg.r1);
  cpu.setR(2, 0x80247aa4);
  cpu.setR(29, 0x7d002f80);
} else {
  cpu.setR(31, 0x8007a120);
}

console.log(`[m0] mode ${mode}: entry 0x${cfg.entry.toString(16)} -> target 0x${cfg.target.toString(16)}`);
console.log(`[m0] port 2 = ${cfg.ready ? '0xEF (forced: bit 4 low, the probe19 experiment)' : '0xFF (as MAME reads it: probe162, and probe189 through the CPU space every frame)'}`);

const watched = new Map([
  [0x8000aa10, 'udelay loop branch (the measured stall, probe18)'],
  [0x800a7140, 'poll: branch on bit 3'],
  [0x800a7144, 'poll: into udelay'],
  [0x800a715c, 'poll: exit'],
  [0x800a7164, 'NVRAM gate call'],
  [0x800a7198, 'gate passed -> LEDs'],
  [0x80002214, 'the measured return address'],
  [0x80006970, 'CG wait loop: call 0x80004778'],
  [0x80006984, 'CG wait loop: exited'],
  [0x800022b0, 'main loop call'],
  [0x800022b4, 'main loop branch (target)'],
  [0x80009050, 'frame commit (terminator + bank flip)'],
  [0x8000907c, 'walk trigger (the commit tail)'],
  [0x8007e928, 'frame producer: mailbox-agreement spin'],
  [0x8007e2cc, 'frame producer: display-script arm'],
  [0x8007e950, 'frame producer: record writer'],
  [0x8007e968, 'record writer: first agreement check'],
  [0x8007e9e0, 'record writer: check after the write'],
  [0x8007e2d8, 'producer: arm routine vicinity'],
  [0x8007e3e0, 'producer: second streamer copy'],
]);

const hits = new Map();
const profile = new Map();
let hitTarget = false;
let error = null;
const watchReg = process.env.M0_WATCH ? Number(process.env.M0_WATCH) : null;
let watchLeft = 40;
let fillLogged = 0;
// M0_STOP=<addr>: stop the run at a PC and dump every GPR, to read state inside a loop the run
// has not left yet.
const stopPc = process.env.M0_STOP ? Number(process.env.M0_STOP) : null;
const stopAfter = process.env.M0_STOP_N ? Number(process.env.M0_STOP_N) : 1;
let stopHits = 0;
let hitStop = false;
const ringOn = !!process.env.M0_RING;
const sendOn = !!process.env.M0_SEND;
let sendLogged = 0;
const profileOn = !!process.env.M0_PROFILE;
const fillOn = !!process.env.M0_FILL;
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
      if (pc === cfg.target) {
        if (!hitTarget) {
          hitTarget = true;
          console.log(`[m0] reached the target after ${cpu.steps} steps (M0_AFTER=${afterTarget})`);
        }
        if (!afterTarget) break;
        if (!afterUntil) {
          afterUntil = cpu.steps + afterTarget;
          // The boot's own loops (the udelay at 0x8000AA10 and the timebase reader) would swamp the
          // histogram, so a continued run profiles only what the main loop and its interrupts execute.
          if (profileOn) profile.clear();
        }
      }
    }
    if (pc === 0x800022b4 && !irqArmed) { irqArmed = true; nextIrq = cpu.tb + FRAME_TICKS; }
    // Only the interrupt is modelled: the mailbox byte its handler waits on is written by the board's SHARC
    // in MAME (dsp_comm_sharc_w), never by the PPC, so a run without the SHARC leaves that wait blocked - the
    // guest parks at 0x8007E964. See bus.js and the README's *Running the main loop*.
    if (irqArmed && cpu.tb >= nextIrq) {
      cpu.raiseExternal(CG_IRQ);
      nextIrq += FRAME_TICKS;
      irqRaised += 1;
      bus.cgFrames = irqRaised; // the frame count the bus gates the DSP handover on
    }
    if (pc === 0x8000907c) bus.consumeFrameList();
    // The SHARC's own interrupt, once per frame the guest actually takes (0x8000202C is the frame
    // handler's entry, so a tick that fires while the previous one is still pending adds nothing).
    // The list it would walk already ended in the end handler when the guest committed it
    // (consumeFrameList at 0x8000907C), and that post is the byte this frame compares against; a post
    // here as well would toggle the byte twice per frame against the tag's single toggle.
    if (pc === 0x8000202c) bus.dspFrame();
    if (stopPc !== null && pc === stopPc && ++stopHits >= stopAfter) {
      // The main loop's mailbox wait (0x800065B0): it compares bits 6-7 of the DSP's byte with
      // the tag byte at [[r2+8]] + 0x24. Printing both names what the wait actually wants.
      if (pc === 0x800065b0) {
        const holder = bus.read32(0x80247aa4 + 8);
        const tagPtr = bus.read32(holder);
        console.log(`[m0] wait 0x800065B0: tag 0x${bus.read8(tagPtr + 0x24).toString(16)} at [[r2+8]]=0x${holder.toString(16)} -> 0x${tagPtr.toString(16)}+0x24, mailbox byte 0x${bus.read8(0x780c0003).toString(16)}`);
      }
      hitStop = true; break;
    }
    if (afterUntil && cpu.steps >= afterUntil) { console.log('[m0] M0_AFTER budget spent'); break; }
    if (sendOn) {
      // Who calls the pattern filler, and with what count: r3 = target, r4 = count, r5 = state ptr,
      // r6..r8 = mode flags. Logged at the entry so the caller (lr) and its operand are both visible.
      // 0x80053E08 is the console's "send this many bytes" routine: r3 points at a word holding the
      // count. Logged because the chain spends a very long time inside it.
      if (pc === 0x80053e08 && sendLogged < 40) {
        sendLogged += 1;
        console.log(`[m0] send 0x80053e08 from lr=0x${(cpu.lr >>> 0).toString(16)} r3=0x${cpu.r(3).toString(16)} count=[r3]=0x${bus.read32(cpu.r(3)).toString(16)} r4=0x${cpu.r(4).toString(16)}`);
      }
      if (fillOn && fillLogged < 40 && (pc === 0x80004b80 || pc === 0x80004ad0 || pc === 0x8000494c || pc === 0x80004c1c || pc === 0x8000484c)) {
        fillLogged += 1;
        console.log(`[m0] fill 0x${pc.toString(16)} from lr=0x${(cpu.lr >>> 0).toString(16)} r3=0x${cpu.r(3).toString(16)} r4=0x${cpu.r(4).toString(16)} r5=0x${cpu.r(5).toString(16)} r6=0x${cpu.r(6).toString(16)} r7=0x${cpu.r(7).toString(16)} r8=0x${cpu.r(8).toString(16)}`);
      }
    }
    if (profileOn) profile.set(pc, (profile.get(pc) || 0) + 1);
    if ((i & 0xfffff) === 0 && i) console.log(`[m0] ... ${i} steps, pc=0x${pc.toString(16)}`);
    // The ring buffer is only needed to explain a failure, and reading the instruction word for
    // every step is a large share of the run time, so M0_RING=1 turns it on.
    if (!ringOn) { cpu.step(); continue; }
    // M0_WATCH=<n>: print every write to GPR n, with the instruction that made it.
    const watched0 = watchReg === null ? 0 : cpu.r(watchReg);
    const slot = ringN % RING;
    ringPc[slot] = pc;
    ringW[slot] = bus.read32(pc);
    ringLr[slot] = cpu.lr;
    ringN += 1;
    cpu.step();
    if (watchReg !== null && cpu.r(watchReg) !== watched0 && watchLeft > 0) {
      watchLeft -= 1;
      console.log(`[m0] r${watchReg}: 0x${watched0.toString(16)} -> 0x${cpu.r(watchReg).toString(16)} by 0x${pc.toString(16)} (${bus.read32(pc).toString(16)})`);
    }
  }
} catch (e) {
  error = e;
}

const secs = Math.max(0.001, (Date.now() - t0) / 1000);
console.log('');
console.log(`[m0] steps ${cpu.steps} in ${secs.toFixed(1)}s (${(cpu.steps / secs / 1e6).toFixed(1)}M/s)`);
console.log(`[m0] pc=0x${(cpu.pc >>> 0).toString(16)}  lr=0x${(cpu.lr >>> 0).toString(16)}  r1=0x${cpu.r(1).toString(16)}  ctr=0x${(cpu.ctr >>> 0).toString(16)}`);
console.log(`[m0] r3=0x${cpu.r(3).toString(16)} r6=0x${cpu.r(6).toString(16)} r7=0x${cpu.r(7).toString(16)} r8=0x${cpu.r(8).toString(16)} r9=0x${cpu.r(9).toString(16)} r12=0x${cpu.r(12).toString(16)}`);
console.log(`[m0] r22=0x${cpu.r(22).toString(16)} r23=0x${cpu.r(23).toString(16)} r24=0x${cpu.r(24).toString(16)}`);
console.log(`[m0] r28=0x${cpu.r(28).toString(16)} r29=0x${cpu.r(29).toString(16)} r30=0x${cpu.r(30).toString(16)} cr=0x${(cpu.cr >>> 0).toString(16)} tb=${cpu.tb}`);
console.log(`[m0] msr=0x${(cpu.msr >>> 0).toString(16)} evpr=0x${(cpu.evpr >>> 0).toString(16)} srr0=0x${(cpu.srr0 >>> 0).toString(16)}: ${cpu.exceptions} external interrupts taken, ${irqRaised} raised (CG counter [0x80250034] = 0x${bus.read32(0x80250034).toString(16)})`);
if (hitStop) {
  // M0_DUMP=<addr>,<addr>: print eight words at each address, to read the state a compare depends
  // on (pointers and flags) rather than guessing them.
  for (const s of (process.env.M0_DUMP || '').split(',').filter(Boolean)) {
    const base = Number(s);
    let line = '';
    for (let i = 0; i < 8; i++) {
      line += `0x${bus.read32((base + 4 * i) >>> 0).toString(16)} `;
    }
    console.log(`[m0] dump 0x${base.toString(16)}: ${line.trim()}`);
  }
  let line = '';
  for (let i = 0; i < 32; i++) {
    line += `r${i}=0x${cpu.r(i).toString(16)} `;
    if (i % 4 === 3) { console.log(`[m0] ${line.trim()}`); line = ''; }
  }
}
for (const [step, pc, v] of writeLog) {
  console.log(`[m0] byte store 0x${(writeAddr >>> 0).toString(16)} = 0x${v.toString(16)} at step ${step} by 0x${pc.toString(16)}`);
}
if (cgLog) {
  for (const [step, v, answer] of cgLog) {
    console.log(`[m0] cg exchange at ${step}: wrote 0x${v.toString(16)}, answer 0x${answer.toString(16)}`);
  }
}
console.log(`[m0] watched hits: ${[...hits.entries()].map(([a, n]) => `0x${a.toString(16)}x${n}`).join(' ') || 'none'}`);
console.log(`[m0] sysreg port reads ${bus.reads7d00}, watchdog kicks ${bus.watchdogWrites}, LEDs 0x${bus.led.toString(16)}`);
const bootPtr = bus.read32(0x80247aa4);
console.log(`[m0] boot flag: [0x80247AA4]=0x${bootPtr.toString(16)} -> [0x${bootPtr.toString(16)}]=0x${bus.read32(bootPtr).toString(16)}`);
// The channel block is the address the guest itself loads (`lwz r3,[r2+2412]` at 0x8007E2FC, r2 =
// 0x80247AA4 -> 0x80248410), not the word stored at 0x803E5E2C: that address *is* the block, and its
// first halfwords are the state/substate pair (0 when idle), so dereferencing it read address 0 and
// reported an empty script for a block that had one. Read through the small-data word instead.
const ch = bus.read32(0x80247aa4 + 0x96c);
console.log(`[m0] display script: block 0x${ch.toString(16)}, id ${bus.read16(ch + 0xc4)}, base 0x${bus.read32(ch + 0xc).toString(16)}, record ${bus.read16(ch + 8)}, armed set 0x${bus.read32(ch + 0xf4).toString(16)}, slot offset 0x${bus.read32(ch + 0xf8).toString(16)}, sequence[0..3] ${[0,2,4,6].map((o) => bus.read16(ch + 0x14 + o).toString(16)).join(' ')}`);
console.log(`[m0] DSP walk: ${bus.dspWalks} walk(s), ${bus.dspRecords} records, ${bus.dspTiles} tile records, ${bus.dspPixels} pixels, ${bus.dspDmaRecords} blit records / ${bus.dspDmaWords} payload words${bus.dspWalkError ? `, first error: ${bus.dspWalkError}` : ''}`);
console.log(`[m0] CG parity: ${bus.cgParityMiss} commit(s) started with the byte and the tag out of step`);
console.log(`[m0] CG comm: ppc byte 0x${bus.cgPpcByte.toString(16)}, sharc byte 0x${bus.cgSharcByte.toString(16)}, dsp state 0x${bus.cgState.toString(16)}, shared bank ${bus.cgSharedBank}, dsp ${bus.cgDspReset ? 'held in reset' : 'released'}, irq lines ${bus.cgDspIrq0}/${bus.cgDspIrq1}, 3d ${bus.cgDsp3d ? 'enabled' : 'disabled'}`);
console.log(`[m0] LAN board: ${bus.lanBytes} bytes uploaded, last byte 0x${bus.lanByte.toString(16)}, command 0x${bus.lanCommand.toString(16)}`);
console.log(`[m0] unmapped reads: ${bus.top(bus.unmappedReads) || 'none'}`);
console.log(`[m0] unmapped writes: ${bus.top(bus.unmappedWrites) || 'none'}`);

if (error || !hitTarget) {
  console.log('[m0] last instructions (pc word lr):');
  for (let i = Math.max(0, ringN - RING); i < ringN; i++) {
    const s = i % RING;
    console.log(`   0x${(ringPc[s] >>> 0).toString(16).padStart(8, '0')}  ${(ringW[s] >>> 0).toString(16).padStart(8, '0')}  lr=0x${(ringLr[s] >>> 0).toString(16)}`);
  }
}
if (profile.size) {
  const top = [...profile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  console.log('[m0] hottest PCs: ' + top.map(([a, n]) => `0x${(a >>> 0).toString(16)}x${n}`).join(' '));
  console.log(`[m0] distinct PCs visited: ${profile.size}`);
}
// M0_RAMDIFF: how the run's RAM differs from the image it started from, so a divergence can be
// traced to the memory some routine is reading rather than to the routine.
if (process.env.M0_RAMDIFF) {
  let runs = 0, first = [];
  for (let i = 0; i < ramImage.length; i++) {
    if (bus.ram[i] === ramImage[i]) continue;
    runs += 1;
    if (first.length < 8) first.push(`0x${(0x80000000 + i).toString(16)}: ${ramImage[i].toString(16)}->${bus.ram[i].toString(16)}`);
  }
  console.log(`[m0] ram differs in ${runs} bytes; first: ${first.join(' ')}`);
}
if (error) console.log(`[m0] STOPPED: ${error.message}`);
console.log(hitTarget && !error ? `[m0] REACHED 0x${cfg.target.toString(16)}` : `[m0] did not reach 0x${cfg.target.toString(16)}`);
