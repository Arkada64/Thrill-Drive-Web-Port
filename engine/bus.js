import { SharcApp } from './sharc.js';

/**
 * The bus the engine's first runs need: the game's own RAM, and the three stubs the boot requires.
 *
 * Every region here is taken from a measured fact in `tools/ghidra/boot-handshake.md`, not from a
 * guess about the hardware:
 *
 *   0x80000000  4 MB main RAM, the image from `dumps/ram.bin` (address = file offset + 0x80000000)
 *   0x7E000000  4 MB prgrom: 713a04.16t and 713a05.14t interleaved as 32-bit words
 *   0x7F000000  2 MB prgrom: 713ab01.27p
 *   0x7D000002  sysreg read, I/O port 2 — §6: bit 3 low means "2D ready"; the ROM polls it
 *   0x7D010000  sysreg write block — accepts and ignores (§6), except the Timekeeper below
 *   0x7D020000  M48T58Y Timekeeper NVRAM, 8 KB — §7: the boot verifies three block sums through it
 *               (probe188 reads the chip's first 16 bytes at this address)
 *   0x74000000  K037122 2D register window — accepted and dropped until the 2D layer is rendered
 *   0x78000000  CG shared RAM, two 64 KB banks, selected by bit 0 of a write at 0x780C0000 — §5:
 *               untouched during boot, but the 2D init zeroes all 0x8000
 *               halfwords of it at 0x8000635C, refills it at 0x80006380, then sums it back at
 *               0x80006390 (measured: the block reads zero at 0x80006370)
 *   0x780C0000  CG comm register, four lanes (probes 191-196): lane 0 the host's command, lane 1 the
 *               DSP's constant 0x80 status, lane 2 zero, lane 3 a mailbox with the host's byte on one
 *               side and the DSP's on the other. Lane 1 is a measured constant; lane 3's DSP side is
 *               modelled from the board's own program (probe199's dump of 0x20086-0x20095), not from
 *               the lane taps, which never report a sub-dword store into this dword handler. The
 *               0x0E/0x0F commands through that mailbox reach the board's parameter window at
 *               0x03500000, which is not on this bus at all: `cgParam` holds it and the lane-3 handler
 *               answers from it (probe205-210, README)
 *   0x7A000000  Voodoo aperture — not modelled; dropped and counted
 *
 * Anything unmapped reads 0 and drops writes, but every dropped access is counted by page so a run
 * reports what it was missing instead of silently succeeding.
 */

const RAM_BASE = 0x80000000;
const RAM_SIZE = 0x400000;

// Timebase ticks per step of the ROM board's status nibble (probe174: 100 831 measured).
const ROMBOARD_TICK = 100831;

export class Bus {
  constructor({ ram, nvram, ready, prgrom }) {
    if (ram.length !== RAM_SIZE) throw new Error(`RAM image must be ${RAM_SIZE} bytes`);
    this.ram = new Uint8Array(ram);
    this.nvram = new Uint8Array(0x2000); // M48T58Y: 8 KB at 0x7D020000-0x7D021FFF
    if (nvram) this.nvram.set(nvram.subarray(0, Math.min(nvram.length, this.nvram.length)), 0);
    this.ready = ready;
    // prgrom images, already in the byte order the board presents (see read8). The boot's
    // self-test sums both windows, so without them the machine reads zeros and halts.
    this.prgromLow = prgrom ? prgrom.low : null;
    this.prgromHigh = prgrom ? prgrom.high : null;
    // Two 64 KB banks, as konppc allocates it (`DSP_BANK_SIZE * 2/4` words); the PPC window below indexes
    // `offset + bank * 0x4000` words into it, i.e. byte `bank << 16`.
    this.shared = new Uint8Array(0x20000);
    // The CG comm register as measured in probes 191-196: the host's own command in lane 0 and, in
    // lane 3, the DSP's byte, which the CG program's loop produces from the host's writes (read path).
    // Lane 1 is a constant and lane 2 is zero on the read side.
    // CG board ↔ PPC mailbox, split the way konppc_device keeps it: our byte goes to the SHARC
    // (cgPpcByte, what the DSP reads at its port 0) and the SHARC's byte is what the PPC reads back
    // (cgSharcByte). cgState is m_dsp_state, returned in bits 16-23 of the same read.
    this.cgPpcByte = 0;
    this.cgSharcByte = 0x82;
    // The DSP half's consumer, ported from the uploaded application (engine/sharc.js). It runs when
    // the guest flips the shared-RAM bank, over the half the DSP is about to look at - the list the
    // guest finished writing before the flip. Errors are kept rather than thrown: a run must report
    // an index this port has no handler for, not die inside a bus write.
    this.sharc = new SharcApp();
    this.dspWalks = 0;
    /** Commits that started with the DSP's byte and the host's tag out of step (see
     *  `consumeFrameList`): one walk and one tag toggle per commit keeps them equal. */
    this.cgParityMiss = 0;
    this.dspRecords = 0;
    this.dspTiles = 0;
    this.dspPixels = 0;
    this.dspDmaRecords = 0;
    this.dspDmaWords = 0;
    this.dspWalkError = null;
    this.cgState = 0x80; // m_dsp_state at device_start
    this.cgSharedBank = 0; // m_dsp_shared_ram_bank, from bit 0 of a write at +0
    this.cgDspReset = true; // the DSP is held in reset until the guest releases it (bit 4 of a write at +0)
    this.cgDspIrq0 = 0;
    this.cgDspIrq1 = 0;
    this.cgDsp3d = false; // m_enable_3d, from bit 6 of a write at +1
    // The DSP's byte as measured at the init: 0x00 until frame 487, 0x82 from frame 488 (probe197/198).
    // Each host write to this lane is one exchange and stores the DSP's answer here, so the guest's
    // reads only take it. Which exchange it is comes from the guest's own byte, not from a count:
    //   * 0x800062F4-0x80006310 reads this byte, keeps its bit 7 and writes that back - the entry to
    //     the 0x20086 loop, whose first stored byte is index 0;
    //   * the 0x80 link-test calls at 0x8000642C write `shadow | arg2` with `arg2` walking 0x7F down to
    //     0, so the loop's iteration index is `0x80 - arg2`, which is what 0x80004624 demands;
    //   * the loop's last write (arg2 = 0) and the call after it are the sender's two checksum bytes
    //     (0x20096-0x200A5), packed back at 0x800064AC as `(b2 & 0x7F) << 7 | (b1 & 0x7F)`;
    //   * anything else is a command (0x0D/0x0E/0x0F), answered with the idle status byte 0x00/0x80
    //     probe197 measured, whose low bits are zero as 0x8000466C requires.
    // cgExpect is the arg2 the loop's next iteration needs, so a write that does not continue the
    // guest's own run leaves the loop instead of being taken for an iteration. That is what keeps a
    // repeated CG init working: it re-enters through the same 0x80006310 write, which this model
    // recognises from the byte rather than from how many writes came before.
    this.cgPhase = 0;
    this.cgExpect = 0x7f;
    // Whether the loader has finished and the application it loaded is the one answering. Until the
    // block sum of `0x20096` has gone out (`cgPhase` 2), the replies come from the loader's own loop;
    // after it, the application writes the byte and the walk's USTAT1 stores are what it says.
    this.cgAppRunning = false;
    // Bit 7 of every answer is the shadow the guest will compare it against, and the DSP's echo that
    // 0x20087-0x2008A derive from the host's byte. The two guest protocols place the read differently:
    // 0x80004590 toggles its shadow at 0x800045B8 *before* the read it checks and stores afterwards, so
    // the byte it reads back carries the next shadow, while 0x8000466C reads after a command and wants
    // the shadow the caller toggled to. Both are the guest's shadow, and every loop exchange carries it
    // in the byte it writes, so the model follows it there instead of inventing a phase of its own.
    this.cgShadow = 0x80;
    // The board's parameter window behind the 0x0E/0x0F commands: the SHARC data space at
    // 0x03500000-0x035000FF that 0x80003E34's self-test addresses (probe205-210). Measured, at every
    // frame boundary: the word at 0x03500000 reads 0x0001121A and 0x03500002 reads 0x04000000 from
    // frame 490 on (all zero before), those two being exactly what the test's first two checks
    // demand. One address is one 32-bit word, and a 0x0F write stores only the byte lane its address
    // selects (`addr & 3`, taken from the same lane of the value); that is what the measured
    // read-backs show at frame 500, when the test's loop has written `r28 << 24` to 0x03500004 and
    // `r28` to 0x0350000F with r28 = 0xE2: the window reads 0xE2000000 at the first address and
    // 0x000000E2 at the second (probe209). The first address's own initial byte is 0x00, which is why
    // the test's write of 0 to 0x03500000 leaves it reading 0x0001121A - the lane it writes is
    // already zero, not a write-protected register.
    // The board's own status word at 0x02480000 is the other measured address (probe211): 0x0FFFF03F at
    // every frame boundary from before frame 30 through the init, then 0x0FFFF03F/0x0FFFF43F from frame
    // 593 on. Bit 10 (0x400) is the handshake between the two sides, and both sides' code says so:
    // 0x80002DF4 writes 0 to 0x02480048 and then requires bits 8-11 of this word to be set for more than a
    // hundred consecutive reads, while the DSP's own program (0x200EE-0x20109, dumped by probe215) spins
    // on `(DM(0x02480000) & 0x0FFFF3BF) == 0x0FFFF03F` - the same bit, waiting for it to clear again.
    // A 0x0F write to the command register 0x02480048 raises it, and the board's answer is what the host's
    // poll then reads; the clear side is the DSP's, which this engine does not run.
    this.cgParam = new Map([
      [0x03500000, 0x0001121a],
      [0x03500002, 0x04000000],
      [0x02480000, 0x0ffff03f],
    ]);
    this.unmappedReads = new Map();
    this.unmappedWrites = new Map();
    this.reads7d00 = 0;
    this.led = 0;
    this.watchdogWrites = 0;
    this.lanByte = 0;
    this.lanBytes = 0;
    this.lanCommand = 0;
    this.lanBusy = 0;
    this.lanReg = new Uint8Array(0x20);
    this.lanArmed = new Uint8Array(0x20);
    // probe181's rest state at frame 250, before the boot touches the block: the board holds
    // 0xFF at offset 3, 0x55 0x55 at 6/7 and 0x06 at 9, and offset 0 already has its pending bit
    // set - which is what the first ready wait of the firmware upload reads.
    this.lanReg[3] = 0xff; this.lanReg[6] = 0x55; this.lanReg[7] = 0x55; this.lanReg[9] = 0x06;
    this.lanArmed[0] = 1;
    // The CPU's timebase, needed by the time-varying ports below. The runner points this at the
    // core's counter once both exist; before that the clock reads zero.
    this.timebase = () => 0;
  }

  note(map, addr) {
    const page = addr >>> 12;
    map.set(page, (map.get(page) || 0) + 1);
  }

  // The 0x0E/0x0F parameter window (see cgParam). 0x8000614C leaves the address in the block's first
  // two halfwords (0x8000617C/0x80006180: `sth addr >> 16` then `sth addr`) and the value in the next
  // two (0x80006188/0x8000618C: `sth value >> 16` then `sth value`); 0x800061EC leaves only the
  // address and reads its answer back from those two, packing `(w6 << 16) | w4` at 0x800062A4 -
  // which is why an answer of `w` is placed as `w & 0xFFFF` in the low pair and `w >>> 16` in the high.
  cgParamRead(addr) {
    return this.cgParam.get(addr >>> 0) || 0;
  }

  cgParamWrite(addr, value) {
    addr >>>= 0;
    const shift = 8 * (3 - (addr & 3)); // the addressed lane, in the word's big-endian byte order
    const byte = (value >>> shift) & 0xff;
    const w = this.cgParamRead(addr);
    this.cgParam.set(addr, ((w & ~(0xff << shift)) | (byte << shift)) >>> 0);
  }

  // The sum the host takes at 0x80006390 and the CG program takes at 0x20096: 0x1500 halfwords of
  // the block, one program byte per halfword. Kept as a real sum of the block rather than a constant
  // so it moves with whatever the uploader at 0x80006380 wrote.
  // The sum the guest compares against is computed by the DSP over the same block, and the DSP's view of the
  // shared RAM is the other bank (`dsp_shared_ram_r_sharc` indexes `(bank ^ 1) * DSP_BANK_SIZE_WORD`). The
  // guest fills its window, flips the bank bit and only then asks for the sum - at which point the DSP reads
  // the half the guest just wrote (0x8000635C-0x800063C8 fills and sums it, 0x800063CC flips the bank).
  cgBlockSum() {
    const b = (this.cgSharedBank ^ 1) * 0x10000;
    const sh = this.shared;
    let s = 0;
    for (let i = 0; i < 0x1500 * 2; i += 2) s = (s + ((sh[b + i] << 8) | sh[b + i + 1])) >>> 0;
    return s;
  }

  // The DSP's half of the hand-off. `0x80009050` flips the bank after the guest has written the
  // list into the window it was looking at, so the half the DSP now sees (`bank ^ 1`, konppc's
  // `dsp_shared_ram_r_sharc`) is the one just finished. Handing it to the ported application
  // consumes it: the walk advances the DSP's pointer, writes the Voodoo registers the records
  // carry and copies its tile records. Errors are recorded, not thrown.
  // The frame's list is complete when the guest's 0x80009050 has appended the 0 terminator and
  // reset the cursor to 0x78000000 (`sth r0,[r6]`/`stw r4,[r3+24]` at 0x80009078/0x8000907C). The
  // walk then sees what the guest just wrote, in the window the PPC itself uses.
  // Called at the guest's commit instruction (0x8000907C), which only ever runs on a list the guest
  // itself staged, so there is no frame-count guard here: the 2D init commits its first list before
  // the frame loop exists, and skipping that walk leaves the DSP's byte a toggle behind the tag.
  consumeFrameList() {
    const half = this.cgSharedBank * 0x10000;
    // A zero first word is not "nothing to do": `0x20098` reads index 0 and dispatches to the end
    // handler (`0x200AA`), which posts the byte - the same toggle an idle frame's walk makes. Skipping
    // it here would leave the byte a toggle behind the tag the commit just toggled.
    const view = this.shared.subarray(half, half + 0x10000);
    if (process.env.M0_DSPDUMP && !this.dspDumped) {
      this.dspDumped = true;
      const w = [];
      for (let i = 0; i < 0x80; i += 1) w.push(((view[i * 2] << 8) | view[i * 2 + 1]).toString(16).padStart(4, '0'));
      console.log(`[m0] frame list at bank ${this.cgSharedBank}: ${w.join(' ')}`);
    }
    const before = this.cgSharcByte & 0xff;
    const tagBefore = this.cgTagByte() & 0xff;
    // One walk per commit and one tag toggle per commit (0x80006500) is what keeps the two in
    // step, so a commit that starts with them disagreeing is a model error, counted rather than
    // hidden. The comparison is at *entry*: inside the commit the tag toggles after 0x8000907C, so
    // the pair is briefly out of step there by design.
    if ((before & 0x80) !== (tagBefore & 0x80)) this.cgParityMiss += 1;
    try {
      const report = this.sharc.walk(view);
      this.dspWalks = this.sharc.walks;
      this.dspRecords = this.sharc.records;
      this.dspTiles = this.sharc.tileRecords;
      this.dspPixels = this.sharc.pixelsCopied;
      this.dspDmaRecords = this.sharc.dmaRecords;
      this.dspDmaWords = this.sharc.dmaWords;
      this.dspLastEnd = report.end;
      this.cgSharcByte = this.sharc.sharcByte & 0xff;
      if (process.env.M0_DSPLOG) this.logWalk('commit', before, tagBefore);
    } catch (err) {
      if (!this.dspWalkError) this.dspWalkError = err.message;
      // A walk that stopped on an unported index still consumed the records before it; report that
      // rather than zero.
      this.dspWalks = this.sharc.walks;
      this.dspRecords = this.sharc.records;
      this.dspTiles = this.sharc.tileRecords;
      this.dspPixels = this.sharc.pixelsCopied;
      this.dspDmaRecords = this.sharc.dmaRecords;
      this.dspDmaWords = this.sharc.dmaWords;
      // The mailbox still advances: on the machine the record it could not walk is one the DSP has a
      // handler for, and the list ends in the same end handler. Without the post the byte would fall
      // a toggle behind the tag and every later frame's compare would fail.
      this.cgSharcByte = this.sharc.endHandler() & 0xff;
      if (process.env.M0_DSPLOG) {
        // Which records that walk did get through, in the order it walked them: an abort is only
        // diagnosable against the packet words the records claim to be.
        const walked = this.sharc.lastWalkRecords ? this.sharc.trace.slice(-this.sharc.lastWalkRecords) : [];
        const chain = walked.map((t) => `${t.index.toString(16)}@${t.at.toString(16)}`).join(' ') || 'none';
        this.logWalk('commit (aborted)', before, tagBefore, `${err.message}; walked ${chain}`);
      }
    }
  }

  /** `M0_DSPLOG`: which path walked the list, and the byte against the tag at that moment. The
   *  frame producer's agreement loop (`0x8007E950`) only exits when they match, so a walk that
   *  advances one and not the other is visible here first. */
  logWalk(src, before, tagBefore, note) {
    console.log(
      `[m0] walk ${src}: ${this.sharc.lastWalkRecords} record(s), byte 0x${before.toString(16)} -> 0x${(this.cgSharcByte & 0xff).toString(16)},` +
      ` tag 0x${(tagBefore ?? 0).toString(16)} -> 0x${(this.cgTagByte() & 0xff).toString(16)}` +
      (note ? `\n[m0]   ${note}` : ''),
    );
  }


  // The channel's tag byte, `[[r2+8]+0x24]`, which the app-era answer's bit 7 takes and `0x8000466C`
  // compares it against. r2 is the fixed SDA base 0x80247AA4 (the word the image holds at 0x8000001C,
  // set up in m0.mjs), so `[r2+8]` is the slot at 0x80247AAC; the guest then loads that slot's word
  // (0x80250350 on this boot) and its first word, the descriptor (0x8025030C), and uses `+0x24` as a
  // byte: 0x8000614C's `xori 0x80` toggles it, 0x8000466C waits for the answer to match it.
  cgTagByte() {
    const holder = this.read32(0x80247aa4 + 8);
    if (holder < RAM_BASE || holder >= RAM_BASE + RAM_SIZE) return 0;
    const desc = this.read32(holder);
    if (desc < RAM_BASE || desc >= RAM_BASE + RAM_SIZE) return 0;
    return this.ram[desc - RAM_BASE + 0x24];
  }

  // The SHARC's own interrupt. In this model the walk runs when the host commits the list
  // (`consumeFrameList`, at 0x8000907C), so the list the application would have walked at its frame
  // interrupt has already ended in the end handler and posted the byte. A post here as well would
  // toggle the byte twice for one frame while the guest's tag (toggled once, at 0x80006500) moves
  // once, and the next 0x8000208C would compare 0x80 with 0x00. Measured parity (probe197/198: the
  // byte alternating 0x80/0x00 per frame) is reproduced by the per-commit walk, one toggle each.
  dspFrame() {
    return this.cgSharcByte;
  }

  // The SHARC-side byte is the ported application's own (`SharcApp.endHandler`, `0x200AA`-`0x200D5`):
  // konppc writes `m_dsp_comm_sharc` only from `dsp_comm_sharc_w`, the SHARC's store to its port 0 at
  // `0x3400000`, so nothing on the PPC side sets it. The byte changes when the host's write wakes the
  // SHARC (the end handler on an empty list) and when its per-frame interrupt ends a walk - one toggle
  // per event, which is the alternation probe197/198 measured at frame boundaries.

  read8(a) {
    a >>>= 0;
    if (a >= RAM_BASE && a < RAM_BASE + RAM_SIZE) return this.ram[a - RAM_BASE];
    // prgrom, measured by probe166: 0x7F000000 holds 713ab01.27p and 0x7E000000 holds 713a04.16t
    // and 713a05.14t interleaved as 32-bit words, each 16-bit half byte-swapped relative to the
    // file. The 403's 2 GB space wraps the top address bit — the self-test reads its expected
    // constant with `lhz 0xFF1FFFDA`, i.e. 0x7F1FFFDA — so the masked address is what counts.
    const p = a & 0x7fffffff;
    if (this.prgromLow !== null && p >= 0x7e000000 && p < 0x7e400000) return this.prgromLow[p - 0x7e000000];
    if (this.prgromHigh !== null && p >= 0x7f000000 && p < 0x7f200000) return this.prgromHigh[p - 0x7f000000];
    if (a >= 0x7d000000 && a < 0x7d010000) {
      // I/O port 2 at +2. Measured: MAME drives this byte at 0xFF for the whole run (probe162),
      // and the poll's `rlwinm r4,r4,28,0x0F` + `mtcrf 1,r4` puts the byte's **bit 4** into
      // CR7.SO, so 0xEF (1110 1111) is the value that satisfies the wait — 0xF7 leaves bit 4 set
      // and cannot. §2 of boot-handshake.md says bit 3; that is one bit off.
      if ((a & 0xffff) === 2) {
        this.reads7d00 += 1;
        return this.ready ? 0xef : 0xff;
      }
      // Offset 4 is the DSW: `hornet.cpp`'s sysreg_r dispatches 0 -> IN0, 1 -> IN1, 2 -> IN2,
      // 3 -> status, 4 -> DSW, and probe33 read it once during boot as 0x3F (probe187 re-samples
      // it across the boot and reads the flag it produces). The init's 0x800A6B28 inverts bit 7 of
      // the byte into 0x80250014, so 0x3F stores 0 there, which is the value the LAN self-test is
      // forked on at 0x800A9DC8. A 0xF7 fallback here set that bit and sent the engine down the
      // full register-test path the machine never takes.
      if ((a & 0xffff) === 4) {
        this.reads7d00 += 1;
        return 0x3f;
      }
      this.reads7d00 += 1;
      return 0xf7;
    }
    // ROM-board status port, measured by probes 167, 168, 173 and 174. Byte 1 is the board id 0xFF
    // and is mirrored at +8; the board check at 0x800A8AE0 inverts it into r31, so 0xFF is the only
    // value that lets the socket flags pass. Byte 0 is not a constant: probe 167/168 saw 0xFFFF in
    // the first 400 frames, but probe 174 shows byte 0 becomes a free-running nibble that advances
    // once per ~100 831 timebase ticks (5.16 per 60 Hz frame, ~327 Hz), mirrored at +8. Probe 173
    // confirms the machine reads 0x08FF there late in the boot and reaches 0x800022B4.
    //
    // The handshake loop at 0x800A8AF0 leaves only through its 1000-change counter
    // (`cmpi cr3,r26,1000` at 0x800A8B2C, then `bge cr3` at 0x800A8B54), so a static byte 0 spins
    // until the 0x09896800-tick timeout and halts the boot with error 0x20. 1000 changes at the
    // measured 100 831-tick rate is ~100.8 M ticks, inside that budget with the expected slack.
    // Tested before the Timekeeper window, which would otherwise answer this address out of NVRAM.
    if (a >= 0x7d030000 && a < 0x7d030010) {
      const off = a & 0xf;
      if (off === 1 || off === 9) return 0xff;
      if (off === 0 || off === 8) return Math.floor(this.timebase() / ROMBOARD_TICK) & 0x0f;
      return 0;
    }
    // LAN-board window, measured by probe176: 0x7D040000-0x7D0400FF reads 0xFF everywhere (an
    // undriven bus) except the live register at 0x7D040040. The boot's LAN dialogue (0x800A8740)
    // clocks a byte out of 0x7D010004 and then waits for bit 1 of the low nibble at 0x7D040040
    // (`beq cr7` on the nibble it puts in CR7), so a window of zeroes loops 1000 times and returns
    // the timeout code 1, which fails checks 0x30/0x31/0x32 and parks the POST on an error screen.
    // The floating 0xFF supplies the ready bit; the register at 0x40 is not modelled beyond that.
    if (a >= 0x7d040000 && a < 0x7d040100) return 0xff;
    // 0x7D010000-0x7D0100FF, measured by probe176: every byte reads 0x00.
    if (a >= 0x7d010000 && a < 0x7d010100) return 0;
    // LAN-board register file, measured by probe179 (and certified by the boot's own table at
    // 0x8023F330, which lists 0x7D050000-0x7D05001F against check codes). Offset 0 is the upload
    // port: the boot expands a packet and hands every byte to a callback (0x800A88C0) that waits for
    // its ready bit and then writes the byte here, storing error 1 in the expander's cell if a wait
    // runs past 0x7D00 ticks. The ready bit is bit 7 - the routine's `rlwinm r0,r0,28,0xF` plus
    // `mtcrf 0x01` puts the byte's *high* nibble in CR7 and `blt cr7` tests its MSB - and probe179
    // measured 0x80 here while the boot was uploading (29,490 writes, one per expanded byte) and
    // 0x00 once it was idle, which is also what the boot's own verification expects of this address.
    // So the bit is a transfer flag: set by a byte write, cleared when the board command at
    // 0x800A887C writes 0x80 to 0x7D040020.
    // Every register echoes the byte last written to it, which is what the boot's own table test at
    // 0x800A8484 verifies (it writes r29+i and compares the read-back). Offset 0 additionally
    // carries the transfer flag while the firmware upload is running: probe179 read 0x80 there for
    // the whole 29,490-byte transfer and 0x00 at rest, and probe182 found that a read *clears* that
    // flag (its own reads inside the write tap collapsed the transfer to 1,681 writes), so the guest
    // re-arms it by writing the next byte.
    if (a >= 0x7d050000 && a < 0x7d050020) {
      const off = a & 0x1f;
      const v = (off === 0 && this.lanBusy) ? (this.lanReg[0] | 0x80) : this.lanReg[off];
      this.lanArmed[off] = 0;
      return v;
    }
    // The sysreg write block is write-only (its reads measure 0, probe176); the Timekeeper is the
    // separate 8 KB window at 0x7D020000, `map(0x7d020000, 0x7d021fff).rw("m48t58")` in hornet.cpp,
    // and probe188 reads the chip's first 16 bytes there - the same 47 4B 37 31 ... A8 C1 block the
    // boot checksums at 0x800A6FE8. Base 0x7D010000 put the image one 64 KB window too low, so the
    // boot saw zeros and the game-ID check took its fatal branch at 0x800A7020.
    if (a >= 0x7d010000 && a < 0x7d020000) return 0;
    if (a >= 0x7d020000 && a < 0x7d022000) return this.nvram[a - 0x7d020000] | 0;
    if (a >= 0x78000000 && a < 0x78010000) return this.shared[this.cgSharedBank * 0x10000 + (a - 0x78000000)];
    // CG comm register, four lanes, measured by probe191 (800 frames of sampling) and probe192/193
    // (the same frames with the host's shadow beside them):
    //   lane 0  the host's command byte - all seven of the boot's writes land here (0x00 0x01 0x00
    //           0x01 0x01 0x03 0x03 at 0x80006970/0x8000699C/0x80006794/0x80054230: board select,
    //           reset, IRQ acknowledge), and nothing else touches it
    //   lane 1  reads 0x80 at every frame of 800, and still reads 0x80 while the host writes 0x01 and
    //           0x03 into that half, so it is the DSP's status line rather than a latch
    //   lane 2  reads 0x00 at every sample
    //   lane 3  the DSP's byte: 0x00 at rest, 0x82 then 0xEC on the 2D init's first two frames, then
    //           0x80/0x00 from frame 490 on and again through the main loop, paired frame by frame
    //           with the host shadow at 0x80250330 (probe193: f488 shadow 0x80/lane 0x82, f492
    //           0x00/0x00, f494 0x80/0x80, f514 0x80/0x00).
    //
    // LANE 3 IS A MAILBOX, and both sides of it are read out of the code. konppc's PPC read is
    // `m_dsp_comm_sharc[0] | (m_dsp_state << 16)` (cgboard_dsp_comm_r_ppc), so byte 1 is the DSP's
    // state (0x80 at every sample of probe197) and byte 3 the DSP's byte; `dsp_comm_sharc_w` is the
    // only writer of the latter, and the host's byte travels the other way - `cgboard_dsp_comm_w_ppc`
    // stores bits 0-7 into `m_dsp_comm_ppc[offset]`, which `dsp_comm_sharc_r` returns.
    //
    // The CG program that drives it is at 0x20086-0x20095 (program RAM dumped by probe199,
    // disassembled with `unidasm -arch sharc`), entered with the state probe200 reads: M0 = 0 (set at
    // 0x2007D, so `DM(I0, M0)` *is* the mailbox), I0 = 0x03400000, R14 = 0x80.
    //
    //   20086  R8 = R8 XOR R8,  R1 = DM(0x00, I0)   ; R1 = the host's byte
    //   20087  R1 = R1 AND R14                      ; keep bit 7 only
    //   20088  R2 = 0x0000007F
    //   20089  R2 = R2 OR R1,  R3 = R1              ; R3 = the bit being echoed
    //   2008a  R1 = BTGL R1 BY 7                    ; invert it
    //   2008b  R12 = 0x000000FF
    //   2008c  LCNTR = 0x0080, DO (0x20095) UNTIL LCE
    //   2008d  R3 = BTGL R3 BY 7,  DM(I0, M0) = R1  ; store the answer
    //   2008e  R2 = BTGL R2 BY 7,  R0 = DM(I0, M0)  ; read the host's byte back
    //   20090  COMP(R3, R0),  R0 = DM(0x00, I0)
    //   20091  IF NE, JUMP (0x0002008F), ELSE R0 = R0 AND R12   ; wait for the host's echo
    //   20092  COMP(R2, R0)
    //   20093  IF NE, JUMP (0x00020093), ELSE R1 = R1 XOR R14
    //   20094  R1 = R1 + 1
    //   20095  R2 = R2 - 1,  USTAT1 = R2            ; DO-loop countdown
    //
    // The store at 0x2008D comes *before* the `XOR` and `+ 1` at 0x20093/0x20094, so one entry stores
    // 0x00, 0x81, 0x02, 0x83, ... - the low 7 bits are the iteration index and bit 7 its parity - and
    // `LCNTR = 0x80` ends the entry at 0x20095.
    //
    // The host half is 0x80004590, read from the image: it toggles its shadow at 0x800045B8/0x800045C4,
    // then builds `shadow | arg2`, stores that to lane 3 at 0x80004614, and compares the byte it read
    // *before* that store (`r3`, from 0x80004610) with `(shadow ^ 0x80) | arg1` (`r5`, 0x80004618 -
    // 0x80004624). Its caller 0x8000642C calls it 0x80 times, walking arg1 up from 1 while arg2 falls
    // from 0x7E, which is the sequence above; that is why 0x80006310 writes the shadow into lane 3
    // first - it is the byte the program then masks and inverts.
    //
    // WHAT THE WRITE TAPS SHOW, AND WHAT THEY CANNOT. probe195/196 count every lane tap over 3000
    // frames - well past the main loop at 597 - and the register takes **7 writes in total, all to
    // lane 0** (`80006970`, `8000699C`, `80006794`, `80054230`, plus the watchdog routine's PCs), all at
    // frames 213-215, and **none** to lane 1, 2 or 3. That is not evidence that the host never writes
    // lane 3: the handler is one dword at 0x780C0000-3 and the taps only ever reported its dword-half
    // stores, so a sub-dword store into lane 3 is invisible to them - the same blindness as RAM, where
    // probe193's read tap missed the shadow byte at 0x80250330 while its value changed. The code
    // settles it: 0x80004614 is a `stb` into lane 3 that the engine executes on every exchange, and the
    // loop above cannot complete an exchange without the host's byte. So probe195/196 are recorded as
    // inconclusive about lane 3, and the shadow byte as unobserved rather than unwritten.
    //
    // WHERE THE INIT STOPS. With the sequence modelled below, 0x80004590 succeeds on all 0x80 exchanges
    // of the link test at 0x8000642C - the engine reaches 0x80006464, which only happens when every
    // call returned success - and then stops at the 14-bit checksum compare at 0x800064B8: `r3 = 0x80`
    // (the two following exchanges, indexes 0 and 1) against `r23 & 0x3FFF = 0x3CC9`, `r23` being the
    // sum of 0x1500 halfwords read back from 0x78000000 after the call at 0x80006380 rewrites that
    // buffer (it reads back zero at 0x80006370, before that call). Those two exchanges are the open
    // question and are deliberately not tuned: the mailbox also carries values (`DM(0x03400000) = R15`
    // at 0x201F0, `= USTAT2` at 0x20209/0x2021B, `= R12` at 0x200AE), so they may be the DSP reporting
    // a checksum rather than the loop's next bytes, and probe200's taps on the SHARC's own mailbox
    // address fired zero times, so that traffic is not measured yet.
    if (a >= 0x780c0000 && a < 0x780c0004) {
      const off = a & 3;
      // MAME's konppc_device::cgboard_dsp_comm_r_ppc returns one word for the whole four-byte range:
      //     m_dsp_comm_sharc[board][0] | (m_dsp_state[board] << 16)
      // so the PPC reads the SHARC's byte at +3, the DSP state at +1, zero in the two unused lanes - and
      // its own byte (m_dsp_comm_ppc) is not readable through this window at all. The state starts at
      // 0x80 (device_start) and only gains 0x10 from the PPC's write at +0 (see the write side).
      if (off === 1) return this.cgState & 0xff;
      if (off === 2) return 0x00;
      if (off === 3) return this.cgSharcByte & 0xff;
      return 0x00;
    }
    if (a >= 0x74000000 && a < 0x74080000) return 0;
    if (a >= 0x7a000000 && a < 0x7c000000) return 0;
    if (a < 0x80000000) this.note(this.unmappedReads, a);
    return 0;
  }

  read16(a) {
    a >>>= 0;
    const o = (a - RAM_BASE) >>> 0;
    if (o <= RAM_SIZE - 2) {
      const r = this.ram;
      return ((r[o] << 8) | r[o + 1]) >>> 0;
    }
    return ((this.read8(a) << 8) | this.read8(a + 1)) >>> 0;
  }

  read32(a) {
    a >>>= 0;
    // Every instruction fetch is a 32-bit RAM read, so RAM gets its own path instead of four
    // read8 calls; the boot spends hundreds of millions of steps and this is most of the cost.
    const o = (a - RAM_BASE) >>> 0;
    if (o <= RAM_SIZE - 4) {
      const r = this.ram;
      return ((r[o] << 24) | (r[o + 1] << 16) | (r[o + 2] << 8) | r[o + 3]) >>> 0;
    }
    return ((this.read8(a) << 24) | (this.read8(a + 1) << 16) | (this.read8(a + 2) << 8) | this.read8(a + 3)) >>> 0;
  }

  write8(a, v) {
    a >>>= 0;
    v &= 0xff;
    if (a >= RAM_BASE && a < RAM_BASE + RAM_SIZE) { this.ram[a - RAM_BASE] = v; return; }
    // LAN-board ports (probe179): 0x7D050000 latches one byte per write - the upload of the expanded
    // packet - and 0x7D040020 takes the board's command line (written 0 then 0x80 at 0x800A886C and
    // 0x800A887C). Kept out of the nvram image, which is a separate device.
    // LAN-board register file (see the read side): the boot writes a pattern here and reads it back
    // at 0x800A8484, so the block holds what is written; offset 0 also counts the uploaded bytes,
    // which are the expanded packet's bytes, one per write.
    if (a >= 0x7d050000 && a < 0x7d050020) {
      const off = a & 0x1f;
      this.lanReg[off] = v;
      if (off === 0) { this.lanByte = v; this.lanBytes += 1; this.lanArmed[0] = 1; }
      return;
    }
    if (a >= 0x7d040000 && a < 0x7d040100) {
      if ((a & 0xff) === 0x20) { this.lanCommand = v; if (v & 0x80) this.lanBusy = 0; }
      return;
    }
    // LAN-board transfer bracketing (see the read side below): the routine raises bit 6 of
    // 0x7D010004 to start a block (0x800A8794) and pulses 0x7D040020 low then 0x80 when it is done
    // (0x800A886C, 0x800A887C). Inferred from those writes; the port's measured values are the two
    // ends of it - 0x80 while the block is running, 0x00 once the board has taken it.
    if (a >= 0x7d010000 && a < 0x7d010100 && (a & 0xff) === 4) {
      if (v & 0x40) this.lanBusy = 0x80;
      return;
    }
    // The external interrupt's acknowledge: the ISR's callee (0x80006720) clears bits 4-5 of the CG state
    // byte at [state+0xB], stores it to 0x7D010007 and then stores the saved byte back - the only thing the
    // handler writes to this block. Modelled as the CG's pending bit dropping until the next frame raises
    // it; which register the real board clears on is not observable from the guest side.
    if (a >= 0x7d010000 && a < 0x7d010100 && (a & 0xff) === 7 && this.cgIrqAck) { this.cgIrqAck(); return; }
    if (a >= 0x7d020000 && a < 0x7d022000) { this.nvram[a - 0x7d020000] = v; return; }
    if (a >= 0x7d000000 && a < 0x7d020000) {
      const off = a & 0xffff;
      if (off <= 1) this.led = v;
      if (off === 6) this.watchdogWrites += 1;
      return;
    }
    if (a >= 0x78000000 && a < 0x78010000) { this.shared[this.cgSharedBank * 0x10000 + (a - 0x78000000)] = v; return; }
    // See the read side: the host owns lane 0 (its command) and the board drives lanes 1 and 2, which
    // keep the values measured above whatever the host stores at them. A write to lane 3 is the host's
    // byte going into the mailbox (`m_dsp_comm_ppc`), which the CG program reads; the byte the host
    // reads back is the DSP's answer, modelled here.
    if (a >= 0x780c0000 && a < 0x780c0004) {
      const off = a & 3;
      // MAME's konppc_device::cgboard_dsp_comm_w_ppc decodes this word by byte lane:
      //   +0  bit 0 = shared-RAM bank (switches the window below to the other 64 KB), bit 1/2 = the DSP's
      //       IRQ0/IRQ1 lines, bit 4 clear = DSP held in reset, bit 5 = PCI register select, bit 7 sets
      //       m_dsp_state |= 0x10
      //   +1  bit 6 = m_enable_3d
      //   +3  the byte the SHARC reads at its port 0 (m_dsp_comm_ppc)
      // None of the control bits come back through this window, and the DSP is not run here, so they are
      // recorded rather than acted on - except the state bit, which the read side returns, and the bank,
      // which selects half of the shared RAM below. The rest are what the run reports: the IRQ lines are how
      // the guest wakes the DSP (0x33 = assert IRQ0 around the mailbox byte, 0x31 = release it), the 3D flag
      // is konppc's output_3d_enabled(), and `dsp ... released` is this same bit 4.
      if (off === 0) {
        // The bank flip is the handover, not a second walk: the guest finishes the list at
        // `0x80009050`'s tail and the DSP consumes it there (`consumeFrameList`, at `0x8000907C`).
        // Walking the same half again on this write counted one list twice - measured as 6 walks for
        // 4 commits - and the walk count is what the summary reports, so the flip only moves the bank.
        this.cgSharedBank = v & 1;
        this.cgDspIrq0 = (v >> 1) & 1;
        this.cgDspIrq1 = (v >> 2) & 1;
        this.cgDspReset = ((v >> 4) & 1) === 0;
        if (v & 0x80) this.cgState = (this.cgState | 0x10) & 0xff;
        return;
      }
      if (off === 1) { this.cgDsp3d = ((v >> 6) & 1) !== 0; return; }
      // One host write at +3 is one exchange, and the guest's byte says which one it is (see cgPhase
      // above). The answer computed here is the engine's stand-in for the SHARC program's own store to
      // its port 0 (dsp_comm_sharc_w), which is the only thing that writes m_dsp_comm_sharc in MAME; it
      // lands in cgSharcByte, the latch the read side returns.
      if (off === 3) {
        const arg = v & 0x7f;
        let data;
        // Once the application runs, the loader's phases never come back: a write whose low bits are
        // zero is an ordinary command then, not the 0x20086 loop's entry.
        if (!this.cgAppRunning && this.cgPhase === 1) {
          if (arg !== 0 && arg === this.cgExpect) {
            // the next iteration of the loop entered at 0x20086: its index is the guest's own countdown
            // (stored at 0x2008D before the increment at 0x20094), and the byte carries the shadow, so
            // the answer carries the one the guest's next toggle reaches
            this.cgShadow = v & 0x80;
            data = ((0x80 - arg) & 0x7f) | ((~this.cgShadow) & 0x80);
            this.cgExpect = arg - 1;
          } else if (arg === 0 && this.cgExpect === 0) {
            // `arg2 = 0` closes the loop (LCNTR = 0x80 spent): the sender's first byte is the sum's bits
            // 0-6, and its second, bits 7-13, answers the exchange after this one
            this.cgShadow = v & 0x80;
            data = (this.cgBlockSum() & 0x7f) | ((~this.cgShadow) & 0x80);
            this.cgPhase = 2;
          } else {
            // not the iteration the guest's run is on, so the loop is not running: answer as a command
            this.cgPhase = 0;
            this.cgShadow ^= 0x80;
            data = this.cgShadow;
          }
        } else if (!this.cgAppRunning && this.cgPhase === 2) {
          this.cgShadow = v & 0x80;
          data = ((this.cgBlockSum() >>> 7) & 0x7f) | ((~this.cgShadow) & 0x80);
          this.cgPhase = 0;
          this.cgAppRunning = true;
          // The byte is the SHARC's and its parity must agree with the tag the loader left, or the
          // first application write's toggle lands the two out of step and its wait (0x8000466C
          // compares bit 7, then requires bits 0-6 clear) times out.
          this.sharc.ustat1 = this.cgTagByte() & 0x80;
        } else if (!this.cgAppRunning && arg === 0) {
          // 0x80006310 stores the byte it read at 0x800062F4, bit 7 only, back into the mailbox: the
          // loop's entry, whose first stored byte is index 0
          this.cgShadow = v & 0x80;
          data = (~this.cgShadow) & 0x80;
          this.cgPhase = 1;
          this.cgExpect = 0x7f;
        } else {
          // The application does not decode the host's byte (probe230, boot-handshake.md §70.2): in its
          // era nothing writes `m_dsp_comm_sharc` but the walk-end handler's `DM(0x03400000) = USTAT1`
          // (`0x200AB`, and the `0x200D5` past the `RTI` delay slot). That handler sets bit 6 at
          // `0x200AA` and clears it at `0x200D0`, so the byte the host reads outside its body is
          // `0x00`/`0x80` - bit 7 only, bits 0-6 zero. Probes agree: lane 3 read `0x00` until frame
          // 487, `0x82` in the frame the app became executable, then `0x80`/`0x00` from frame 490
          // (probe197/198), and `0x80` on frames 609-614 (probe225). The low bits are not USTAT1's
          // `0x0C`: that byte is what the SHARC *reads* at `0x3400000` (probe214), which konppc serves
          // from `m_dsp_comm_ppc` - the host's own byte - not from USTAT1 (`dsp_comm_sharc_r`).
          // Bit 7 is the DSP's own, not the host's: the host's write wakes the SHARC, whose walk ends in
          // the handler at `0x200AA`-`0x200D5`, posting USTAT1 twice (`0x200AB` with bit 6 set, then
          // `0x200D5` after `0x200D4`'s bit-7 toggle). Each exchange therefore toggles the byte - which
          // is why every sender toggles the channel's tag at the same point (`0x800059EC` for `0x0D`,
          // `0x80006248` for `0x0F`) and then waits in `0x8000466C` for the two to agree.
          // The two parameter commands still carry a word through the block (see cgParamRead): 0x0F stores
          // it in the window, 0x0E puts the window's word where 0x800061EC packs its answer from.
          if (this.cgAppRunning) {
            data = this.sharc.endHandler();
          } else {
            // Before the application runs the loader answers, and its replies are the shadow the guest
            // carries in its own byte (see the comment above cgPhase).
            this.cgShadow ^= 0x80;
            data = this.cgShadow;
          }
          if (arg === 0x0f) {
            // The half the block is in: the guest writes the mailbox byte at 0x80006264 and only then flips
            // the bank bit for the DSP at 0x80006274 (with IRQ0), so the block it just stored went into the
            // PPC's current window - and the DSP, reading its own view after that flip, sees the same half.
            const b = this.cgSharedBank * 0x10000;
            const addr = ((this.shared[b] << 24) | (this.shared[b + 1] << 16) | (this.shared[b + 2] << 8) | this.shared[b + 3]) >>> 0;
            const value = ((this.shared[b + 4] << 24) | (this.shared[b + 5] << 16) | (this.shared[b + 6] << 8) | this.shared[b + 7]) >>> 0;
            this.cgParamWrite(addr, value);
            // 0x02480048 is the host's command register for the status word at 0x02480000: a write there
            // raises the pending bit (0x400) that 0x80002DF4's poll waits for (see cgParam).
            if (addr === 0x02480048) {
              this.cgParam.set(0x02480000, (this.cgParamRead(0x02480000) | 0x400) >>> 0);
            }
          } else if (arg === 0x0e) {
            const b = this.cgSharedBank * 0x10000;
            const addr = (this.shared[b] << 24) | (this.shared[b + 1] << 16) | (this.shared[b + 2] << 8) | this.shared[b + 3];
            const w = this.cgParamRead(addr >>> 0);
            this.shared[b + 4] = (w & 0xffff) >>> 8; this.shared[b + 5] = w & 0xff;
            this.shared[b + 6] = w >>> 24; this.shared[b + 7] = (w >>> 16) & 0xff;
          }
        }
        this.cgPpcByte = v & 0xff;
        this.cgSharcByte = data & 0xff;
        // Diagnostic hook for the runner (M0_CGLOG): one exchange, the guest's byte and the answer stored.
        if (this.onCgWrite) this.onCgWrite(v & 0xff, this.cgSharcByte);
        return;
      }
      return;
    }
    if (a >= 0x74000000 && a < 0x74080000) return;
    if (a >= 0x7a000000 && a < 0x7c000000) return;
    this.note(this.unmappedWrites, a);
  }

  write16(a, v) {
    a >>>= 0;
    const o = (a - RAM_BASE) >>> 0;
    if (o <= RAM_SIZE - 2) {
      this.ram[o] = v >>> 8; this.ram[o + 1] = v;
      return;
    }
    this.write8(a, v >>> 8);
    this.write8(a + 1, v);
  }

  write32(a, v) {
    a >>>= 0;
    const o = (a - RAM_BASE) >>> 0;
    if (o <= RAM_SIZE - 4) {
      const r = this.ram;
      r[o] = v >>> 24; r[o + 1] = v >>> 16; r[o + 2] = v >>> 8; r[o + 3] = v;
      return;
    }
    this.write8(a, v >>> 24);
    this.write8(a + 1, v >>> 16);
    this.write8(a + 2, v >>> 8);
    this.write8(a + 3, v);
  }

  top(map) {
    return [...map.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8)
      .map(([p, n]) => `0x${(p << 12).toString(16)} x${n}`).join(' ');
  }
}
