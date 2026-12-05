/**
 * The port's first real game code: the boot's 2D-ready poll.
 *
 * Not a stub. These three routines are transcribed from the ROM — the loop at 0x8000A70F0
 * (0x8000A7130-0x8000A7158) and `udelay` at 0x8000A9D4 — and they run against the stub bus in
 * `sysreg.js` the same way they run against hardware: read a byte, test a bit, delay, repeat.
 * Everything they touch is already evidenced in `tools/ghidra/boot-handshake.md` §1-§4.
 *
 * What this exercises that direct stub calls could not: the poll and `udelay` are the two
 * pieces of code that made MAME hang, so running them for real is the first check that the
 * stub's port-2 answer is the right one in the place that actually uses it.
 */

import { SYSREG_PORT2_READY_BIT, SYSREG_READ } from './sysreg.js';
import { WATCHDOG, udelay } from './timing.js';
import { BOOT_SOUND_LEVEL, createVolume, initialiseVolume } from './volume.js';
import { CG_CONTROL, initialise2d } from './k001604-init.js';
import { configureView } from './cg-view.js';
import { applyRecordToGlobal } from './global-settings.js';
import { configureAnalog } from './analog-setup.js';
import { createLanState, initialiseLan } from './lan-init.js';
import { selectDisplayTiming } from './display-timing.js';
import { clearFrameState } from './frame-state.js';
import { checkGameId } from './game-id.js';
import { fillScreenRecord, SCREEN_RECORD_BYTES } from './screen-record.js';
import { initialiseConsole, printRtcOk } from './console.js';
import { program2dRegisters, program2dWindow } from './k037122.js';
import { program2dView } from './two-d-view.js';
import { capture2d } from './two-d-snapshot.js';
import { clearObjectTable, resetGameState, synchroniseInstructionStream } from './boot-state.js';
import { GlobalBlock } from './global-block.js';
import { createWorkQueue } from './mainloop.js';

// Re-exported from `timing.js` because that is where they now live; this is the name the boot's
// own comment block refers to, and the sound-control pulses call the same routine.
export { WATCHDOG, udelay };
import { TIMEKEEPER, CHECKSUM_WORDS, CHECKSUM_BLOCKS } from './timekeeper.js';
import {
  HISTORY,
  createSettingsImage,
  readSettingsImage,
  readSettingsRecord,
  unpackSettingsRecord,
  updateHistory,
  validateTimeFields,
} from './nvram-settings.js';

/**
 * The byte the loop polls. `lbz r4,-0x2F7E(r29)` with `r29 = 0x7D002F80` — the same
 * `lis 0x7d00` + `addic 0x2f80` idiom the block's other readers use — so the address is
 * `0x7D000002`, I/O port 2 on the read side of the sysreg block.
 *
 * That `r29` was not an assumption: it was read out of `udelay`'s `stmw` save area at
 * `r1+0x44` while the machine sat in the stall (`probe18`), which is what identified the
 * polled register in the first place.
 */
export const SYSREG_PORT2 = SYSREG_READ.base + 0x2;

/** `li r3,0x3e80` at 0x8000A7134: 16 000 us between attempts. */
export const POLL_INTERVAL_US = 16000;

/**
 * The boot's wait for bit 3 of `0x7D000002` to read 0, 16 ms per attempt, indefinitely.
 *
 * Straight from the disassembly:
 *
 *   800a7130  lbz    r4,-0x2f7e(r29)      ; this read
 *   800a7134  li     r3,0x3e80            ; POLL_INTERVAL_US
 *   800a7138  rlwinm r4,r4,0x1c,0x1c,0x1f ; low nibble into CR7's condition bits
 *   800a713c  mtcrf  1,r4
 *   800a7140  bns    cr7,0x800a715c       ; bit 0 clear -> done
 *   800a7144  bl     0x8000a9d4           ; udelay(16000), which kicks the watchdog
 *   800a7148  lbz    r4,-0x2f7e(r29)      ; and around again
 *   800a7158  bso    cr7,0x8000a7144      ; bit 0 set -> wait another 16 ms
 *
 * There is no timeout and no counter: the ROM has one exit and it is the polled bit going low. The
 * original has no bound, and neither does this — a hang here is the hardware's own behaviour, not
 * a bug in the port, and the stub is what decides which way it goes.
 *
 * The bit is **bit 3**, settled from the encodings rather than from the mnemonics:
 *
 *   800a7138  rlwinm r4,r4,0x1c,0x1c,0x1f   ; byte bits 0-3 -> CR7 LT,GT,EQ,SO
 *   800a713c  mtcrf  1,r4                   ; CRM bit 7 selects CR7
 *   800a7140  bc     4,31,0x800a715c        ; BO=00100: branch if CR[BI]==0; BI=31 = CR7.SO
 *   800a7144  bl     0x8000a9d4             ; udelay(16000), which kicks the watchdog
 *   800a7158  bc     12,31,0x8000a7144       ; BO=01100: branch if CR[BI]==1; BI=31 = CR7.SO
 *
 * `bns`/`bso` on CR7 test that field's SO, and the rotate puts byte bit 3 there, so the loop exits
 * when bit 3 is clear and waits while it is set. An earlier transcription here tested bit 0: that
 * was wrong, and the stub's old 0xFE (bit 0 clear, bit 3 set) would have failed the real test while
 * passing the wrong one. Both sides now use `SYSREG_PORT2_READY_BIT` (0x08), so the stub answers
 * 0xF7 and this test reads the same bit the ROM does.
 *
 * What MAME does, measured (`probe26`, `probe27`): its `IN2` leaves bit 3 set, yet the machine
 * still leaves `udelay` — PC 0x8000AA28 at frame 300, 0x800022B4 (the post-init queue loop) by
 * frame 597, with a read tap installed that provably never altered a value (`forced=0`). So an
 * earlier claim here, that MAME "never leaves udelay", was wrong. Why its poll ends with bit 3 set
 * is not explained by this routine and is left open; the port's byte is therefore its own decision.
 *
 * The line's real function is not settled either (drive-board ready or a cabinet input); what is
 * settled is that the software reads the byte once per pass and looks only at bit 3.
 *
 * Returns the attempt count and the microseconds spent waiting, which is the whole observable
 * behaviour of the loop: `{ passes: 1, us: 0 }` is a machine whose 2D side is already ready.
 */
export function waitFor2dReady(bus, clock = { us: 0 }) {
  let passes = 0;
  for (;;) {
    passes += 1;
    if ((bus.read8(SYSREG_PORT2) & SYSREG_PORT2_READY_BIT) === 0) return { passes, us: clock.us };
    udelay(bus, clock, POLL_INTERVAL_US);
  }
}

/**
 * `FUN_00046754` — the Timekeeper NVRAM check that the boot runs as soon as the wait ends.
 *
 * It zeroes three 16-bit accumulators, then for each of the three blocks in the NVRAM image
 * adds its bytes into one of them and compares the complement against a word stored in the
 * image itself:
 *
 *   80046784  lhz r5,[0x7d020014]
 *   80046788  lhz r6,[0x7d020010]
 *   8004678c  lhz r7,[0x7d020012]
 *   80046798  lbzu r9,[0x7d020020]   ; 56 bytes, summed into r10
 *   800467b8  subfic r8,r8,0xffffffff ; complement, 16-bit
 *   800467c0  cmplw cr1,r6,r8         ; block 1 word is 0x7d020010
 *   800467cc  lbzu r8,[0x7d020058]   ; 1440 bytes, compared with 0x7d020012
 *   80046800  lbzu r6,[0x7d0205f8]   ; 1472 bytes, compared with 0x7d020014
 *   80046820  li r3,1 / 80046824 li r4,3 / 80046834 ori r3,r3,4
 *
 * So the return value is a bitmask — bit 0 block 1 failed, bit 1 block 2, bit 2 block 3 — and
 * 0 means the image is self-consistent. The blocks and words are `CHECKSUM_BLOCKS` and
 * `CHECKSUM_WORDS` in `timekeeper.js`.
 *
 * The region is the M48T58Y NVRAM, not RAM the game computes into: this is the cabinet's
 * battery-backed settings image, and the check tells the boot whether it has been set up.
 */
export function verifyTimekeeper(bus) {
  return checksumBlocks(bus).reduce(
    (status, { word, expected }, block) => status | (word === expected ? 0 : 1 << block),
    0,
  );
}

/** One pass over the three blocks: what each sum is, what its complement is, what is stored. */
function checksumBlocks(bus) {
  const at = (offset) => TIMEKEEPER.base + offset;
  return CHECKSUM_BLOCKS.map(([start, length], block) => {
    let sum = 0;
    for (let n = 0; n < length; n += 1) sum = (sum + bus.read8(at(start + n))) & 0xffff;
    return {
      block,
      sum,
      expected: ~sum & 0xffff,
      word: bus.read16(at(CHECKSUM_WORDS[block])),
    };
  });
}

/**
 * `FUN_000469DC` — the routine that writes the NVRAM and then restores its checksum words.
 *
 * Found by scanning the image for stores into 0x7D020000-0x7D021FFF (`scripts/find_nvram_stores.py`
 * in `tools/ghidra`), after three live taps failed to see anything:
 *
 *   80046a54  addic r5,r10,0x1f     ; 56 bytes from 0x7d020020
 *   80046a5c  addc  r4,r0,r4
 *   80046a7c  addic r5,r10,0x57     ; 1440 bytes from 0x7d020058
 *   80046aa4  addic r5,r10,0x5f7    ; 1472 bytes from 0x7d0205f8
 *   80046ab8  subfic r5,r7,0xffffffff
 *   80046ac4  sth   r4,[r3-0x2f4c]  ; 0x7d020014 = complement of block 3
 *   80046ac8  sth   r5,[r3-0x2f50]  ; 0x7d020010 = complement of block 1
 *   80046acc  sth   r0,[r3-0x2f4e]  ; 0x7d020012 = complement of block 2
 *   80046ad0  sth   r4,[r10+20]     ; the same three into a RAM mirror
 *
 * It is the exact inverse of the gate at 0x80046754 and is called from 23 sites, so the words
 * are maintained by whatever writes the NVRAM, not by a dedicated first-boot path. The RAM
 * mirror at `[r10+0x10..0x14]` is not modelled: nothing in the port reads it.
 *
 * The port calls this because it has no settings writer yet. On the cabinet the settings write
 * and this recomputation are the same call; here the image is the factory one, so the sums come
 * out zero and the words become 0xFFFF - the real algorithm applied to real data, not a
 * constant standing in for it.
 */
export function initialiseTimekeeper(bus) {
  const blocks = checksumBlocks(bus);
  for (const { block, expected } of blocks) {
    bus.write16(TIMEKEEPER.base + CHECKSUM_WORDS[block], expected);
  }
  return blocks.map(({ expected }) => expected);
}

/** The two 7-segment LED bytes: 0x7D010000 and 0x7D010001, written 0xFF = all segments off. */
export const LED_BYTES = Object.freeze([0x7d010000, 0x7d010001]);

/**
 * `FUN_0004C608` — the 2D init the verified branch leads into, and the whole of it:
 *
 *   8004c608  lis  r0,0x7d01
 *   8004c60c  addic r3,r0,0x2f70    ; 0x7d012f70, biased back to 0x7d010000
 *   8004c610  li   r0,0xff
 *   8004c614  stb  r0,[r3-0x2f70]   ; 0x7d010000
 *   8004c618  stb  r0,[r3-0x2f6f]   ; 0x7d010001
 *   8004c61c  blr
 *
 * Two sysreg stores and a return: it clears both 7-segment digits. It is called "2D init" by
 * position rather than by content — it is what the boot does next, and it is three
 * instructions.
 */
export function ledsOff(bus) {
  for (const address of LED_BYTES) bus.write8(address, 0xff);
}

/**
 * `FUN_00006720` - the CG handover, the init call at `0x80002294`. Thirteen instructions:
 *
 *   80006720  lwz  r4,0x0004(r2)      ; the global block
 *   80006724  li   r3,0x7D010000
 *   80006728  lbz  r0,0x000B(r4)      ; the CG control byte
 *   8000672c  li   r5,0x74000000
 *   80006730  andi. r0,r0,0x00CF      ; clear bits 4 and 5
 *   80006734  addic r3,r3,0x2F70      ; 0x7D012F70, biased back to 0x7D010000
 *   80006738  stb  r0,-0x2F69(r3)     ; 0x7D010007 = byte & 0xCF
 *   8000673c  addic r5,r5,-0x4070     ; 0x73FFBF90
 *   80006740  li   r0,0
 *   80006744  sth  r0,0x4082(r5)      ; 0x74000012 = 0
 *   80006748  lbz  r4,0x000B(r4)      ; re-read the byte
 *   8000674c  stb  r4,-0x2F69(r3)     ; 0x7D010007 = byte again
 *   80006750  sync
 *   80006754  blr
 *
 * A masked pulse on the CG control register (bits 4-5 cleared, then the byte restored) with the 2D
 * chip's register 0x12 cleared in between: the handover to the CG board. Register 0x12 is the low
 * half of the 0x10 dword, which both `probe 66` and `probe 72` dumps hold as zero, so the clear
 * leaves the register file where the machine has it.
 *
 * The `sync` has no bus effect, and the re-read matters only if the masked store had changed the
 * byte - the port reads it back the same way rather than assuming.
 */
export function handoverToCg(bus, state) {
  const before = state.global.read8(0x0b);
  bus.write8(CG_CONTROL, before & 0xcf);
  bus.write16(0x74000012, 0);
  const restored = state.global.read8(0x0b);
  bus.write8(CG_CONTROL, restored);
  return { cgControl: { before, masked: before & 0xcf, restored }, register12: 0 };
}

/**
 * The step after the wait: 0x800A715C-0x800A7198.
 *
 *   800a715c  addi r3,r27,0        ; r27 = the same gate's result from 0x800A70A0
 *   800a7160  bl   0x80046694      ; status print through CR7 (no bus traffic)
 *   800a7164  bl   0x80046754      ; verifyTimekeeper
 *   800a7168  cmpwi r3,0
 *   800a7170  beq  0x800a7198      ; verified -> ledsOff and on with the boot
 *   800a7188  ... udelay(0x3d40) forever   ; not verified -> prints and hangs
 *   800a7198  bl   0x8004c608      ; ledsOff
 *
 * The print at 0x800A7160 is `FUN_00046694`, a CR7 dispatcher onto three message routines
 * (0x80047958 / 0x80047944 / 0x80047930); it touches no hardware, so the port omits it. The
 * failure branch is an unconditional `udelay(0x3D40)` loop — an uninitialised cabinet stops
 * there — and the port reports that instead of spinning: `halted` means the machine would sit
 * in 0x800A7188 forever.
 */
export function continueBoot(bus) {
  const nvram = verifyTimekeeper(bus);
  if (nvram !== 0) return { nvram, halted: true };
  ledsOff(bus);
  return { nvram, halted: false };
}

/**
 * The boot so far, end to end: wait for port 2, restore the NVRAM checksums, take the gate,
 * and write the LED bytes.
 *
 * `initialiseTimekeeper` stands in for the settings write that precedes the gate on hardware;
 * it is the same routine the game itself calls (0x800469DC), run against the same factory image,
 * so the port reaches the 2D init with the machine's own values rather than fabricated ones.
 */
export function start2d(bus, clock = { us: 0 }) {
  const poll = waitFor2dReady(bus, clock);
  const words = initialiseTimekeeper(bus);
  return { ...poll, words, ...continueBoot(bus) };
}

/**
 * The init calls the boot makes between the service routine and the main loop, in order, from
 * 0x8000221C to 0x8000229C. Nine are ported and live in `BOOT_INIT_STEPS`: 0x80002218 -> 0x80052F10,
 * 0x8000221C -> 0x80052E78, 0x8000222C -> 0x80046658, 0x80002238 -> 0x8008A78C,
 * 0x8000225C -> 0x80050A28, 0x80002268 -> 0x8000D2DC, 0x8000226C -> 0x800A6AF4,
 * 0x80002284 -> 0x800891C4 and 0x80002294 -> 0x80006720, and 0x80002288 -> 0x800282D0 (the 2D
 * view, section 39), 0x8000228C -> 0x8004FAF4, 0x80002290 -> 0x800506D8 and 0x8000229C ->
 * 0x80001158 (section 40) are ported too. The only call left in this list is the conditional one,
 * so the sequence now reports `init-complete` - a stage the machine never leaves either.
 *
 * 0x80002210 `bl 0x800A6F58` and 0x80002214 `bl 0x8004C608` are the two that are ported (the
 * wait/gate/LED routine and the LED stores). 0x80002228 `bl 0x80052554` is conditional on the
 * result of 0x8000221C, and 0x80002298 is `sync` with no bus effect.
 *
 * The caller was found by reading the stack during the wait: `probe25` shows the udelay caller
 * as 0x800A7148, its own frame's saved LR as 0x80002214, i.e. the call site is 0x80002210 into
 * 0x800A6F58 — the routine's real entry, one frame before the 0x800A6F70 block that the poll
 * lives in.
 */
export const BOOT_INIT_CALLS = Object.freeze([
  { at: 0x80002228, target: 0x80052554, when: '0x80052e78 returned non-zero' },
]);

/**
 * CPU-control calls at 0x800022A0 and 0x800022A4, kept apart from the list above because they
 * are not routines with effects the port can observe: `0x80001580` sets bit 4 of DCR 0x42
 * (`mfdcr`/`ori 0x10`/`mtdcr`) and `0x80001560` sets MSR bit 15, the external-interrupt enable
 * (`mfmsr`/`ori 0x8000`/`mtmsr`). The port has no DCR file and no interrupt controller yet.
 */
export const BOOT_CPU_CONTROL = Object.freeze([0x80001580, 0x80001560]);

/**
 * The console screen the boot puts up: the context init at `0x8005419C`, which zeroes the console
 * context, sets the 0x30 by 0x40 window and calls `0x80053958` for the CLUT, the font and the text.
 *
 * It is not one of the sixteen init calls, which is why it is not in `BOOT_INIT_STEPS`: the
 * disassembly gives it two callers, `0x800A9DCC` and `0x800A9E04`, both message printers. The boot
 * reaches it while printing, and the taps date the work to frame 213 (`probe 69`).
 *
 * `bootSequence` runs it as its own stage, after the init steps, and reports the outcome as
 * `screen`. That order is the port's, not the ROM's, and it is deliberate: the console clears its
 * window and redraws on every message (`probe 67`: 3072 entries at frame 352, 152 at 372), so what
 * the screen shows while the console is up is the console's own output. The 2D init's clears come
 * later (frame ~470, with `0x8000225C`) and wipe those tiles on the machine too, so the port runs
 * the console at its own frame and records `snapshot` right after it - see `two-d-snapshot.js`.
 */
export const BOOT_SCREEN = Object.freeze({ at: 0x8005419c, target: 0x80053958 });

/**
 * The 2D register block: `0x800067E0` calls `0x80002CE4`, which is where scroll, increments, the
 * window and the char-bank select reach the K037122.
 *
 * `probe 73` taps the register window and gives every store's PC: 24 writes in the whole boot, from
 * three sites - this block at frame 213, the console's char-bank select, and the per-message scroll
 * refresh (`0x8000481C`). This is the only one that sets the scroll, the increments and the window,
 * and it runs before the text screen, so the boot runs it as its own stage ahead of the console.
 */
export const BOOT_2D_REGISTERS = Object.freeze({ at: 0x800067e0, target: 0x80002ce4 });

/**
 * The cabinet ID check: `0x800A6FE8` reads NVRAM 0x00-0x0F (`0x800465F0`), validates its checksum
 * (`0x800466F4`) and matches it against the eight-slot table (`0x800531F4`).
 *
 * It is in the same pre-init block as the 0x800A6F58 wait, and it is what fills `global+0x50..+0x52`
 * and the ID block at `global+0x44..+0x4F` - both already written at frame 440 (probes 89 and 90),
 * before any init call. The byte it leaves at `global+0x51` is the monitor type `0x800A6AF4`
 * dispatches on, so running it before the init steps is what makes that step's selector real rather
 * than zero. The port runs it as its own stage, like `BOOT_SCREEN` and `BOOT_2D_REGISTERS`.
 */
export const BOOT_GAME_ID = Object.freeze({
  at: 0x800a6fe8,
  read: 0x800465f0,
  verify: 0x800466f4,
  match: 0x800531f4,
});

/**
 * The window block: `0x800067AC` calls `0x80002D50`, which fills registers 0x00-0x0E and 0x54.
 *
 * Same caller as the block above, sixteen instructions earlier - the two together are every write
 * the game makes to the chip's register file, apart from the char-bank select and the console's
 * scroll refresh (see `BOOT_2D_REGISTERS` and `refresh2dScroll`).
 */
export const BOOT_2D_WINDOW = Object.freeze({ at: 0x800067ac, target: 0x80002d50 });

/**
 * The boot from the call site that owns the wait, up to the point where 0x800022B0 starts
 * looping: 0x80002210-0x800022B0.
 *
 *   80002210  bl 0x800a6f58      ; wait for port 2, gate the NVRAM, LEDs off
 *   80002214  bl 0x8004c608      ; LEDs off again, unconditionally this time
 *   80002218  ... fifteen init calls ...
 *   800022a0  bl 0x80001580      ; DCR 0x42 bit 4
 *   800022a4  bl 0x80001560      ; MSR external interrupts
 *   800022a8  li r0,1 / stw r0,[r31] ; boot-complete flag at 0x8007A120
 *   800022b0  bl 0x8008a71c      ; and into the queue loop
 *
 * Returns the stage it actually reached, not a claim about the whole sequence. The queue loop
 * itself is `runFrame` in `mainloop.js`, driven by the caller because the ROM's loop has no exit.
 *
 * `stage` counts what really ran, so it moves only when a step is implemented:
 *
 *   'halted'          0x800A6F58 never returned - the NVRAM gate failed and the ROM spins in
 *                     udelay(0x3D40) at 0x800A7188, so 0x80002214 is never reached either
 *   `init-N-of-17`    the wait and both LED stores ran, and N of the seventeen call sites (ten
 *                     implemented steps plus seven listed calls) ran; 0x800022B0 not reached
 *   'init-complete'   all seventeen ran (never returned yet - see BOOT_INIT_STEPS)
 *
 * `next` is the first call still missing (or null when halted), `ported` lists what ran by
 * address, `steps` carries each implemented step's own result, `registers` is the 2D register block
 * (`BOOT_2D_REGISTERS`), `screen` is the text screen the boot puts up (`BOOT_SCREEN`) and
 * `rtcScreen` the RTC result line printed over it, so a caller gets the whole picture - including
 * the K037122's own registers - from `bootSequence` itself rather than having to know which routine
 * to run next. Each screen carries a `snapshot` of tile RAM as that stage left it.
 */
export function bootSequence(bus, clock = { us: 0 }, settings = createSettingsState()) {
  const service = start2d(bus, clock);
  const ported = [0x800a6f58];

  if (service.halted) {
    return { stage: 'halted', complete: false, service, leds: false, ported, steps: [], skipped: [], gameId: null, gameIdAt: BOOT_GAME_ID, unported: BOOT_INIT_CALLS, next: null, cpuControl: BOOT_CPU_CONTROL };
  }

  ledsOff(bus);
  ported.push(0x8004c608);

  // The cabinet ID check runs before the init calls, which is where the machine has it (probes 89
  // and 90 read global+0x50..+0x52 and the ID block at frame 440, and the init calls finish ~557).
  const gameId = checkGameId(bus, settings);
  ported.push(BOOT_GAME_ID.at);

  // The CG view setup at 0x800A9D74 sets `global+0x0B` to 0xC0, which the handover at 0x80002294 then
  // copies to the CG control register. It runs here because probe 77 reads 0xC0 from frame 210 on,
  // before the init calls and the handover - not inside a step, since it is not one of the sixteen.
  const cgView = configureView(bus, settings, clock);
  ported.push(0x800a9d74);

  // The machine's own order: the 2D window and register blocks at frame 213, then the console at
  // 352-372 and the RTC line 58 frames later. They run here, before the init calls, so the init
  // calls that follow (and 0x8000225C's clears among them) land on the screen exactly as they do
  // on the machine - the console is up before the clears, not after them.
  const window = program2dWindow(bus);
  ported.push(BOOT_2D_WINDOW.at);
  const registers = program2dRegisters(bus);
  ported.push(BOOT_2D_REGISTERS.at);
  const screen = initialiseConsole(bus);
  ported.push(BOOT_SCREEN.at);
  const rtcScreen = printRtcOk(bus);

  // The moment the compared frames 420/460 sit at: the console is up and no init call has run yet.
  // The chip state is recorded here as one object - register file, tile RAM, every char bank and
  // the global geometry - so a reader gets a single moment instead of fields from two different ones.
  const snapshot = capture2d(bus, settings);

  const steps = [];
  for (const [index, step] of BOOT_INIT_STEPS.entries()) {
    // The ROM reaches these calls in address order, so a call the step before it skipped is not
    // executed: that is how `0x80002220 beq 0x8000222C` keeps 0x80052554 off a set-up cabinet.
    const previousSkips = index === 0 ? [] : steps[index - 1].skips;
    const reached = !previousSkips.includes(step.at);
    // The ROM runs these calls back to back; the port may have a hole between two implemented
    // steps, so each step reports the unported call sites it did not follow in the ROM's order.
    const previous = index === 0 ? 0 : BOOT_INIT_STEPS[index - 1].at;
    const gaps = BOOT_INIT_CALLS.filter((call) => call.at > previous && call.at < step.at).map(
      (call) => call.at,
    );
    if (!reached) {
      steps.push({ at: step.at, target: step.target, ran: false, detail: null, skips: [], gaps });
      continue;
    }
    const outcome = step.run(bus, settings, clock);
    steps.push({
      at: step.at,
      target: step.target,
      ran: true,
      value: outcome.value,
      detail: outcome.detail,
      skips: step.skips(outcome),
      gaps,
    });
  }
  ported.push(...steps.filter((step) => step.ran).map((step) => step.at));

  // Every step declares its own skips, so the sequence reports what it did without the boot
  // knowing which branch belongs to which routine.
  const skipped = steps.flatMap((step) => step.skips);
  const unported = BOOT_INIT_CALLS.filter((call) => !skipped.includes(call.at));
  const total = BOOT_INIT_STEPS.length + BOOT_INIT_CALLS.length;

  // `complete` describes the steps that ran: true only when none of them left part of its own tree
  // unported. What is still missing from the boot as a whole is `unported` (the init calls left) and
  // `next`, which names the first of them.
  const complete = steps.every((step) => (step.detail?.unported?.length ?? 0) === 0);

  return {
    stage: unported.length === 0 ? 'init-complete' : `init-${BOOT_INIT_STEPS.length}-of-${total}`,
    complete,
    service,
    leds: true,
    ported,
    steps,
    cgView,
    registers: {
      windowWrites: window.writes,
      writes: registers.writes,
      config: registers.config,
      dwords: { ...window.dwords, ...registers.dwords },
    },
    registersAt: [BOOT_2D_WINDOW, BOOT_2D_REGISTERS],
    gameId,
    gameIdAt: BOOT_GAME_ID,
    screen,
    rtcScreen,
    screenAt: BOOT_SCREEN,
    snapshot,
    snapshotAt: { screen: BOOT_SCREEN.at, next: BOOT_INIT_STEPS[0].at },
    skipped,
    unported,
    next: unported[0] ?? null,
    cpuControl: BOOT_CPU_CONTROL,
  };
}

/**
 * The RAM the settings routines read: the slot record, the index that selects one, and the buffers
 * the NVRAM copies land in.
 *
 * On the machine the slot record is `[r2+1580]` and the index the byte at `[r2+82]` (shifted left
 * 4); both live in RAM the port does not model yet. The slot starts `0xFF`, the value `0x80052F10`
 * treats as "field not set in this revision, skip it" (`80052f5c cmplwi cr7,r4,0xff`), and probe 79
 * shows the machine agreeing: NVRAM 0x20 holds the same 0x38 bytes at frame 150 and at frame 600,
 * so its merge changed nothing and never flushed.
 *
 * There is no separate "live record": `0x80052F10`, `0x80052E78`, `0x80052554` and `0x800474B8` each
 * copy NVRAM 0x20 through `0x800469A0` and work on that copy (`readSettingsRecord` in
 * `nvram-settings.js`). So the record the boot's own steps see is the Timekeeper's, and the
 * Timekeeper's starting image decides it. The port has two, both measured:
 *
 *   `new Timekeeper()`                the ROM set's factory image `gk713ka_m48t58y.35d`: "GK713"
 *                                    plus an 8-byte board ID in 0x00-0x0F, **zeros** from 0x10 on.
 *                                    That is the port's blank, and it is 0x00. A cabinet in this
 *                                    state fails the gate at `0x800A7194` and never boots.
 *   `new Timekeeper(cabinetImage)`    a cabinet that has been set up - `port/fixtures/thrilldgkk-m48t58.bin`,
 *                                    a frozen copy of MAME's nvram file for this cab (provenance and
 *                                    sha256 in `port/fixtures/README.md`), whose record at 0x20 is
 *                                    the `03 00 00 00 01 01 0F ...` probe 78's frames carry.
 *
 * `tools/verify-console.mjs` boots the second, because the screens it checks belong to that cabinet.
 */
export function createSettingsState() {
  return {
    // The slot record at [r2+1580]: 0xFF everywhere, so the merge leaves the NVRAM record alone.
    slot: new Uint8Array(0x10).fill(0xff),
    index: 0,
    // The RAM the NVRAM reads land in (`nvram-settings.js`): runtime block, record, scores,
    // history, and the 0x88-byte block the record's signed halfwords go to.
    image: createSettingsImage(),
    // The sound-control level `[r2+2912]` points at (`volume.js`), and the queue object that
    // stands in for the 32-slot ring at `[global+0x80..0x104]` (`mainloop.js`). 0x8008A78C zeroes
    // both, the level and the head/tail.
    volume: createVolume(),
    queue: createWorkQueue(),
    // The global block `[r2+4]` (`global-block.js`): geometry at +0x330.., flags at +0x304/+0x34A,
    // the CG control byte at +0x0B, and the byte 0x8008A78C clears at +0x13.
    global: new GlobalBlock(),
    // The 0x28-byte screen record `[r2+0x564]` = 0x803009FC that 0x8004E2D4 fills (`screen-record.js`).
    record: new Uint8Array(SCREEN_RECORD_BYTES),
    // The LAN board's pool and slot table (`lan-init.js`): [r2+0x58]'s 0x1C34 bytes and the four
    // 0xFF flags [r2+0x68] points at. 0x8000D2DC clears them and writes the header.
    lan: createLanState(),
  };
}

/** Where `0x800469DC` puts that record inside the Timekeeper: NVRAM offset 0x20. */
export const SETTINGS_NVRAM_OFFSET = 0x20;

/**
 * The tail of `0x800469DC`: copy a record into the NVRAM image and restore the checksum words.
 *
 *   80053050  bl 0x800469dc        ; with r3 = 0x20, r4 = 0x38, r5 = the stack record
 *
 * which the routine uses as offset, length and source. Because the record starts at 0x20 it is
 * exactly the block the gate checks, so writing it invalidates the words until they are redone.
 */
export function flushSettings(bus, record) {
  return flushNvramBlock(bus, record, SETTINGS_NVRAM_OFFSET);
}

/**
 * `0x800469DC` for any offset and length: it writes the block into the Timekeeper image and then
 * recomputes the three checksum words. `0x80047280-0x80047288` uses it with the history block.
 */
export function flushNvramBlock(bus, bytes, nvramOffset) {
  for (let i = 0; i < bytes.length; i += 1) {
    bus.write8(TIMEKEEPER.base + nvramOffset + i, bytes[i]);
  }
  return initialiseTimekeeper(bus);
}

/**
 * `0x80052F10` - merge a slot record into the NVRAM settings record and flush if anything moved.
 *
 *   80052f50  bl   0x800469a0     ; copy NVRAM 0x20 (0x38 bytes) to the stack at [r1+0x40]
 *   80052f54  lbz  r4,[r31+6]     ; slot record at table + (index << 4)
 *   80052f5c  cmplwi cr7,r4,0xff  ; 0xff = field not set in this revision, skip it
 *   80052fb0  stb  r4,[r1+96]     ; record[0x20] = slot[6]
 *   80052f...                     ; ... through slot[12] -> record[0x26]
 *   80053044  cmpwi r28,0         ; record[0x27] is a dirty flag: non-zero means flush anyway
 *   8005304c  stb  r30,[r1+103]   ; clear it
 *   80053058  bns  cr4,0x80053060 ; else flush only if a field changed
 *   8005305c  bl   0x800469dc     ; flush: NVRAM 0x20, 0x38 bytes, then the checksums
 *
 * The seven fields land at record offsets 0x20-0x26 in slot order 6..12; a field equal to what
 * the record already holds is left alone, and `0xFF` never overwrites.
 */
export function applySettingsRecord(bus, state) {
  const record = readSettingsRecord(bus);
  let changed = false;
  for (let i = 0; i < 7; i += 1) {
    const value = state.slot[6 + i];
    if (value === 0xff || record[0x20 + i] === value) continue;
    record[0x20 + i] = value;
    changed = true;
  }

  const dirty = record[0x27] !== 0;
  if (dirty) record[0x27] = 0;

  const flushed = dirty || changed ? flushSettings(bus, record) : null;
  return { changed, dirty, flushed };
}

/**
 * `0x80052E78` - are all seven settings fields present?
 *
 *   80052e90  bl   0x800469a0     ; the same 0x38 bytes out of NVRAM 0x20
 *   80052e94  lbz  r0,[r1+96]     ; record[0x20] ... record[0x26]
 *   80052e9c  cmplwi r0,0xff      ; 0xff = field not set
 *   80052ea4  li   r3,0x1         ; any 0xff -> 1
 *   80052eec  li   r3,0x0         ; all present -> 0
 *
 * It returns the value the `cmpwi r3,0 / beq 0x8000222C` at 0x80002220 branches on, so the port
 * returns 1 or 0 rather than a boolean: 1 means "incomplete", and the boot then calls 0x80052554
 * at 0x80002228 (the default-settings path, not ported).
 */
export function settingsFieldsPresent(bus) {
  const record = readSettingsRecord(bus);
  for (let i = 0; i < 7; i += 1) if (record[0x20 + i] === 0xff) return 1;
  return 0;
}

/**
 * `0x80052554` - the settings screen the boot calls at `0x80002228`, and what it does to the record.
 *
 * The call is conditional (`80002220 cmpwi r3,0` / `beq 0x8000222C`), taken only when `0x80052E78`
 * found one of record 0x20-0x26 still `0xFF`. Disassembled from `0x80052554`:
 *
 *   8005256c  li r3,0x20 / li r4,0x38 / addic r5,r1,0x40 / bl 0x800469A0  ; NVRAM 0x20 -> stack
 *   8005257c  lbz ..,0x60(r1) .. 0x66(r1)                               ; record 0x20..0x26
 *   80052588  cmpli cr3,r4,0x00ff / ...                                  ; one test per field
 *   800525d8  stb r24,0x0060(r1)   ; rec[0x20] = 1   (only when it was 0xFF)
 *   80052608  stb r23,0x0061(r1)   ; rec[0x21] = 0
 *   80052628  stb r23,0x0062(r1)   ; rec[0x22] = 0
 *   80052644  stb r24,0x0063(r1)   ; rec[0x23] = 1
 *   8005265c  stb r24,0x0064(r1)   ; rec[0x24] = 1
 *   80052674  stb r24,0x0065(r1)   ; rec[0x25] = 1
 *   8005268c  stb r23,0x0066(r1)   ; rec[0x26] = 0
 *   800526a0  stw r12,0x78(r4)     ; 7 terminates the unset-field list at [r1+0x78]
 *   80052694  stw r4,0x00(r25)     ; [r2+0x608]+0 = count, +4 = the selected row
 *   8005299c  bl 0x800469DC        ; every return path: the record to NVRAM 0x20 + checksums
 *
 * Everything from `0x800526A4` to `0x80052990` is the screen: `0x80054278` and `0x800540E4` set it up
 * and scan input, `0x800529CC` draws the seven rows out of the slot table, `0x800547A8` /
 * `0x80054764` / `0x80054524` are the text, `0x80052744`-`0x800527B0` reads port 0 at `0x7D000000`
 * for key edges and moves the selection, `0x800527E0`-`0x80052960` toggles each row, and the `stb`
 * triples into `0x7D010006` are the lamp byte. The port has no service screen and no input, so
 * that half is named in `unported` rather than modelled.
 *
 * Probe 79 measured the cabinet: with its saved image no field is `0xFF`, so this routine is never
 * reached and NVRAM 0x20 is byte-identical from frame 150 to 600. The port takes the same branch -
 * `settingsFieldsPresent` returns 0 and `bootSequence` marks this step `ran: false`. It only runs
 * for a genuinely unset record, which is the state these defaults are written for; its output is
 * compared with the saved record in `tools/verify-console.mjs`.
 */
export const MENU_DEFAULTS = Object.freeze([0x01, 0x00, 0x00, 0x01, 0x01, 0x01, 0x00]);

export function applyDefaultSettings(bus) {
  const record = readSettingsRecord(bus);
  const written = [];
  for (let i = 0; i < MENU_DEFAULTS.length; i += 1) {
    const at = 0x20 + i;
    if (record[at] !== 0xff) continue;
    record[at] = MENU_DEFAULTS[i];
    written.push({ at: `0x${at.toString(16)}`, value: MENU_DEFAULTS[i] });
  }

  const flushed = flushSettings(bus, record);
  return {
    at: '0x80052554',
    written,
    unset: written.length,
    // [r2+0x608]: the unset-field list's count (the fields plus a terminator) and its cursor.
    menu: { count: written.length + 1, selection: 0 },
    flushed,
    record: Array.from(record),
    unported: [
      '0x800526a4-0x80052734: the screen setup (0x80054278, 0x800547A8/0x80054764 text)',
      '0x80052738-0x800529cc: input scan (0x800540E4), the row drawing (0x800529CC), block text',
      '0x80052744-0x800527b0: port 0 key edges at 0x7D000000 and the selection move',
      '0x800527e0-0x80052960: the seven row toggles and the lamp stores at 0x7D010006',
    ],
  };
}

/**
 * The init calls the port actually implements, in boot order.
 *
 * Every step has the same shape and its own skip rule, so the sequence can grow without the
 * boot having to know which step decides what:
 *
 *   at, target        the call site and the routine it calls
 *   run(bus, state,   returns { value, detail } - `value` is the routine's result in r3, `detail`
 *            clock)   is whatever that step's outcome is worth reporting (never absent); the
 *                     clock is the one `bootSequence` was given, because ROM code that waits has
 *                     to advance the same timeline the rest of the boot does
 *   skips(outcome)    the call sites this outcome means the boot does not take
 *
 * and `bootSequence` adds `gaps` to every step: the unported call sites between the previous step
 * and this one, which the port did not execute even though the ROM would have.
 */
export const BOOT_INIT_STEPS = Object.freeze([
  {
    at: 0x80002218,
    target: 0x80052f10,
    // 0x80052F10 returns nothing, so value stays 0.
    run: (bus, state) => ({ value: 0, detail: applySettingsRecord(bus, state) }),
    skips: () => [],
  },
  {
    at: 0x8000221c,
    target: 0x80052e78,
    run: (bus) => {
      const value = settingsFieldsPresent(bus);
      return { value, detail: { complete: value === 0 } };
    },
    // 0x80002220 `cmpwi r3,0` / `beq 0x8000222C`: a present record skips the default-settings call.
    skips: (outcome) => (outcome.value === 0 ? [0x80002228] : []),
  },
  {
    at: 0x80002228,
    target: 0x80052554,
    // Only reached when the step above did not skip it; `bootSequence` honours that.
    run: (bus) => ({ value: 0, detail: applyDefaultSettings(bus) }),
    skips: () => [],
  },
  {
    at: 0x8000222c,
    target: 0x80046658,
    // No result: 0x80046658 fills RAM and returns whatever its last call left in r3.
    run: (bus, state) => {
      const bytes = readSettingsImage(bus, state.image);
      const fields = unpackSettingsRecord(state.image);
      const timeValid = validateTimeFields(bus, state.image);
      const history = updateHistory(bus, state.image);
      // 0x80047288: the ring is written back through 0x800469DC only when a day was recorded.
      const flushed = history.wroteNvram
        ? flushNvramBlock(bus, state.image.history, HISTORY.nvram)
        : null;
      return {
        value: 0,
        detail: {
          bytes,
          fields,
          // 80046668: the same routine's second half, the record into global+0x60..+0x6A
          // (`global-settings.js`). This is what the screen record step at 0x80002254 reads.
          // 80046668: the record `0x800469A0` just copied out of NVRAM, not a RAM buffer.
          global: applyRecordToGlobal(state.image.record, state),
          timeValid,
          history: { day: history.day, recorded: history.recorded, elapsed: history.elapsed, cleared: history.cleared, flushed },
          unported: [],
        },
      };
    },
    skips: () => [],
  },
  {
    at: 0x80002238,
    target: 0x8008a78c,
    // The ROM's order: `[global+0x13]` = 0, level = 0, the 64-pulse full-scale reset, the ramp to
    // the requested level, then queue tail = 0 and queue head = 0. `initialiseVolume` owns the
    // level and the pulses; the two clears of the boot's own objects belong here.
    run: (bus, state, clock) => {
      const volume = initialiseVolume(bus, clock, state.volume, BOOT_SOUND_LEVEL);
      state.global.write8(0x13, 0);
      state.queue.head = 0;
      state.queue.tail = 0;
      return {
        value: 0,
        detail: {
          volume,
          level: state.volume.level,
          globalByte19: 0,
          queue: { head: state.queue.head, tail: state.queue.tail },
          unported: [],
        },
      };
    },
    skips: () => [],
  },
  {
    at: 0x80002254,
    target: 0x8004e2d4,
    // Six settings bytes into the record at 0x803009FC. No device is touched: the routine is RAM
    // stores into `[r2+0x564]` and one table lookup in `[r2+0x568]` (`screen-record.js` has the
    // disassembly, both addresses and what the record is and is not known to feed).
    run: (bus, state) => ({
      value: 0,
      detail: fillScreenRecord(state.record, {
        enabled: state.global.read8(0x60),
        mode: state.global.read8(0x61),
        arg3: state.global.read8(0x62),
        arg4: state.global.read8(0x63),
        first: state.global.read8(0x64),
        second: state.global.read8(0x65),
      }),
    }),
    skips: () => [],
  },
  {
    at: 0x80002258,
    target: 0x80042e94,
    // The analog limits block: the record's five limit halfwords become the +-abs pairs, the five
    // sign bytes at global+0x54..+0x58 and the slope at block+0x36, then global+0x11 picks between
    // 0x800432BC (ported: the table and global+0x0E/+0x0F) and 0x80043388 (the calibration screen).
    run: (bus, state) => ({ value: 0, detail: configureAnalog(bus, state) }),
    skips: () => [],
  },
  {
    at: 0x8000225c,
    target: 0x80050a28,
    // The 2D init. `initialise2d` runs the routine's own body: geometry, both RAM clears, the
    // tile-RAM control words, the control-window writes, the CG control byte and the two flags.
    // Its font expansion and display-list seed need RAM data the port does not carry yet, so they
    // come back in `detail.unported` rather than being quietly skipped.
    run: (bus, state) => ({ value: 0, detail: initialise2d(bus, state) }),
    skips: () => [],
  },
  {
    at: 0x80002268,
    target: 0x8000d2dc,
    // The LAN bring-up. `initialiseLan` runs the routine's own body: the 0x1C34-byte pool and its
    // header, the four slot flags, the COMRES pulse through the sysreg shadow, both 0x7D040040
    // polls, the 520 ms of `udelay` the handshake spends, the two LANC1+0x20 stores and
    // `0x8000D0E0`'s ten LANC2 bytes. The three service calls it makes (0x8000C30C, 0x8000C4E0,
    // 0x80001200) and the timebase stamp come back in `detail.unported`.
    run: (bus, state, clock) => ({ value: 0, detail: initialiseLan(bus, state, clock) }),
    skips: () => [],
  },
  {
    at: 0x8000226c,
    target: 0x800a6af4,
    // The display timing choice: five instructions, a `cmpli 1` / `cmpli 2` pair on global+0x51 and
    // a tail call to 0x8004C414 with r3 = 0x4B00 when either matches. The cabinet's byte is 0x04
    // (probe 87), so the port falls through and returns 0x4B00 like the machine. The two following
    // instructions at 0x80002270-0x80002280 store global+0x2C = 1 only when global+0x0E is non-zero
    // - it is 0 here, which the analog check already asserts - so nothing else follows this call.
    run: (bus, state) => {
      const detail = selectDisplayTiming(state);
      return { value: detail.value ?? 0, detail };
    },
    skips: () => [],
  },
  {
    at: 0x80002284,
    target: 0x800891c4,
    // Two stores and a return: `stw r0,0x3C(r3)` and `stb r0,0x18(r3)` into the global block, the
    // frame dispatcher's word and byte. No hardware and no callees. probe 88 has both fields zero
    // on the machine either side of the call, so the check seeds them non-zero and requires the
    // clear - see `frame-state.js`.
    run: (bus, state) => ({ value: 0, detail: clearFrameState(state) }),
    skips: () => [],
  },
  {
    at: 0x80002288,
    target: 0x800282d0,
    // The 2D view. `program2dView` writes the six geometry halfwords into the global block,
    // reads them back and stores the read-backs into the K037122's registers 0x20-0x2A. Probe 91
    // (frames 590-700) and probe 92 (frame 590) hold the result, and probe 92 shows it running
    // between frames 500 and 590 - after the console, which the port therefore runs first. The boot
    // ends at this routine's moment; `boot.snapshot` keeps the earlier one for the comparison.
    run: (bus, state) => ({ value: 0, detail: program2dView(bus, state) }),
    skips: () => [],
  },
  {
    at: 0x8000228c,
    target: 0x8004faf4,
    // The object table: twelve zero words at `table + 0x24/+0x28 + 0x30*i` and the head at
    // 0x80300B5C set to the table itself. No device is touched; probe 95 reads the head at
    // frames 600-700, and the twelve words were already zero at frame 500.
    run: () => ({ value: 0, detail: clearObjectTable() }),
    skips: () => [],
  },
  {
    at: 0x80002290,
    target: 0x800506d8,
    // The game-state bytes: global+0x114/+0x115, the four flags at +0x11C..+0x11F, the halfword
    // at +0x120, and the status block at 0x80300B6C (u32 0, then four 0xFF). Probe 95 reads the
    // block at frames 600-700 and already reads global+0x115 = 1 there, so the check compares
    // the writes rather than the boot's end state.
    run: (bus, state) => ({ value: 0, detail: resetGameState(state) }),
    skips: () => [],
  },
  {
    at: 0x80002294,
    target: 0x80006720,
    // The CG handover: a masked pulse of the CG control byte with K037122 register 0x12 cleared
    // between the two stores. Six unported calls sit between the step above and this one, and its
    // `gaps` names them rather than the port pretending the sequence is contiguous.
    run: (bus, state) => ({ value: 0, detail: handoverToCg(bus, state) }),
    skips: () => [],
  },
  {
    at: 0x8000229c,
    target: 0x80001158,
    // `isync; blr` at 0x80001158: two instructions, an instruction-stream barrier with no bus
    // effect and no RAM write. The port has no instruction cache, so there is nothing to model.
    run: () => ({ value: 0, detail: synchroniseInstructionStream() }),
    skips: () => [],
  },
]);
