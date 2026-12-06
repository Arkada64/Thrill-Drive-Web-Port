/**
 * The CG board's DSP half, ported from the program the host uploads to it.
 *
 * The PowerPC does not draw: it fills a list in CG shared RAM and hands it over (`0x80009050`
 * flips the bank, `0x80008F78`/`0x800090FC` finish it). Everything that reaches the Voodoo is
 * produced by the SHARC application walking that list. Until now this engine had a hand-written
 * stand-in for one boot exchange and nothing that consumed the list, which is why the main loop
 * stalled at the first record of every frame.
 *
 * This module is that consumer. It is a port of the application image, not an instruction
 * interpreter: each routine below is transcribed from the disassembly of a word range in
 * `dumps/p227-prog-2000.bin` (the image probe227 dumped from frame 560 on, once the host had
 * copied the application over the loader), and every constant that appears in it is the one the
 * dumped instruction loads. Where a value is still an inference it says so.
 *
 * What is ported, and from where:
 *
 *   0x20098-0x200A9  the walk's entry: `I4 = 0x400000` (the DSP's view of shared RAM), and the
 *                    dispatch (`R0 = DM(I4, M1)`, `I0 = R0`, `I14 = DM(0x28283, I0)`,
 *                    `JUMP (M8, I14) (DB)`), with the delay slot's `DM(0x2480048) = R1` and
 *                    `DM(0x2821F) = R8`.
 *   0x200AA-0x200D5  the idle handler (`index 0`): the walk's end, the sync helper `0x200D6`,
 *                    the eight-word reply read from `0x2480053` and the status word to
 *                    `0x400010`. Its `BIT SET USTAT1 0x40` is the status byte the host reads.
 *   0x20122          `index 2`: one word, the next index; writes 0 to `0x240004A` in the delay
 *                    slot.
 *   0x2016C-0x20176  `index 5`: two words - the scale exponent at `I4` (`R0 = DM(I4, M2)`, the
 *                    post-modify M2 = 2 that consumes them) and, at `I4 + 1`, a word whose low
 *                    half is the next index. `DM(M1, I4)` at `0x2016C` is the pre-modify form
 *                    (ADSP-2106x manual, Figure 4.3: no I-register update), so both reads are of
 *                    the same two words. The handler scales F1/F2/F3 by the exponent and its
 *                    negation, shifts the old pair down a slot at `I7 + 0x15`/`0x17`, stores
 *                    -1.0 (`0xBF800000`) at `I7 + 0x1E` and jumps on the next index.
 *   0x20162-0x2016B  `index 4`: four words, two 32-bit signed integers built high-half-first
 *                    (`R13 = 16`, `R1 = R1 OR LSHIFT R0 BY R13`) into F2/F3, then the next
 *                    index; the values the previous record latched in R2/R3 go to
 *                    `I7 + 0x18`/`0x19` in the delay slots.
 *   0x20177-0x20181  `index 6`: three 16-bit values, sign-extended and scaled by `-15`
 *                    (`R14 = 0xFFFFFFF1`, `FLOAT Rn BY R14`) into F0/F1/F2, then the next
 *                    index; the raw words go to `I7 - 0x20`/`-0x1F`/`-0x1E`.
 *   0x20182-0x20189  `index 7`: two 16-bit values into F0/F1, the next index, and the raw
 *                    words to `I7 - 0x0D`/`-0x0C`.
 *   0x2018A-0x201A1  `index 8`: three words - a packed word, a value and the next index. Bits 4..3
 *                    of the packed word (`FEXT R12 BY 3:2`) walk a three-step compare cascade that
 *                    selects between the pair this port records as `R1`/`R2` (`0x24266`/`0x245C1`,
 *                    `0x242A7`/`0x24573`, or the scale and the doubled bits-15..5 field it already
 *                    has); bits 2..0 (`FEXT 0:3`) are the fractional part, and the value goes to
 *                    `I6 - 0x14` and the next index to `I6 - 0x15`.
 *   0x201A2-0x201BB  `index 9`: two words - the packed word and the next index. Bit 3 picks a pair
 *                    (`0x2466D`/`0x24727`, or nothing when set), bits 2..0 and 15..4 feed the float
 *                    path, and the stores are the six slots around `I7` listed below.
 *   0x2012A-0x20161  `index 3`: six words and the next index; `M6 = w0`, `M7 = w1`, `I1 = w2`,
 *                    `I2 = w3` and the -443 pair (`0xFE45`, sign-extended) goes to the
 *                    projection state at `0x28220`; `0x2400046` and `0x2400047` are built from
 *                    `(M6 +/- I1)` and `(M7 +/- I2)`. The packing at `0x2015B`-`0x20161` was not
 *                    traced bit by bit (boot-handshake.md §68.3), so the two words are recorded
 *                    as the pair the doc infers, not as a measured register value.
 *   0x2010F-0x20121  `index 1`: eight words - three 32-bit values, a 16-bit one, and the next
 *                    index - written to `0x2400044`/`0x2400052`/`0x240004C`/`0x2400049`, with
 *                    the delay-slot overwrites that make the final values `0x44 = w5:w6`,
 *                    `0x4C = 0`, `0x49 = 0`.
 *   0x20CE1-0x20CFE  `indices 0x5F` and `0x60`: two words and the next index. `w0 + w1` is the
 *                    range's end and it is compared at `0x20CE4`/`0x20CF3` with the start the previous
 *                    record of the same kind left at `I7 - 0x15` (0x5F) or `I7 - 0x14` (0x60). Below
 *                    it, the machine re-dispatches on `I0`, which is still this record's own index -
 *                    an infinite loop - so the port throws instead of hanging.
 *   0x20C98-0x20CBE  `index 0x61`: the DMA channel-6 blit. `w0` is the range's start, `w1` its length
 *                    in words; the two words after it are read, and `w1 - 2` payload words are skipped
 *                    by `MODIFY(I4, M6)` at `0x20CB7` with `M6 = w1 - 2`, so the record spans `w1 + 3`
 *                    words from its index word.
 *   0x20CBF-0x20CE0  `index 0x62`: the same channel with a pair payload - `w0`, `w1`, four more words,
 *                    then `w1 - 2` words taken two per pass of the `LCNTR = w1/2 - 1` loop at
 *                    `0x20CD4`, so the next index is `w1 + 5` words on.
 *   0x20784-0x207AC  `indices 0x37`-`0x3A`: three words each - a 32-bit value built high-half-first
 *                    and the next index - written to `0x2400051`, `0x2400052`, `0x240004D` and
 *                    `0x2400041`; each waits on `IRPTL` bit 17 before storing. `0x3B` is the same
 *                    shape with two words: the value is a whole 32-bit word, and it goes to
 *                    `0x2400042`.
 *   0x207B5-0x207E1  `indices 0x3C`-`0x3F`: three words, the same 32-bit value built high-half-first,
 *                    into `0x240004B`, `0x2400043`, `0x2400044` and `0x240004C` (entry `0x3D`,
 *                    `0x207BF`, is the 0x1F-iteration copy into `0x2400058`-`0x2400076` and is not
 *                    ported: no list this engine has walked uses it).
 *   0x207EC-0x207F5  `index 0x41`: three words into `0x2400050`.
 *   0x2098E-0x209A1  `indices 0x4E` and `0x4F`: three words each, the same 32-bit value, into the
 *                    VRAM packet buffers `0x24802C2` and `0x24804C2`.
 *   0x207F6-0x2084C  `index 0x42`: the 14-word tile record (source in the CG ROM window, VRAM
 *                    destination, stride, width-1, height, format, next index) and its copy
 *                    loops at `0x20811`-0x2081B and `0x20823`-0x20844`.
 *   0x2007D-0x20095  the loader's mailbox link test, run before the host uploads the
 *                    application: `M0 = 0`, `I0 = 0x3400000`, `R14 = 0x80`,
 *                    `R1 = DM(0x00, I0)`, `R1 = R1 AND R14`, `R1 = BTGL R1 BY 7`,
 *                    `DM(I0, M0) = R1` inside `LCNTR = 0x80, DO (0x20095) UNTIL LCE`.
 *
 * Records 4-7 set the F1/F2/F3 register file, and this port keeps no float file: what is
 * transcribed is the packet length, the next index and every data-memory store the handler
 * makes. The scaling arithmetic is named where it matters but not modelled.
 *
 * Records 8 and 9 pass `R1`/`R3` between them - record 9's bit-3 branch reads the pair record 8
 * left - so this port carries those two registers across the walk and says where each value comes
 * from. `R6` and `R7`, which record 9 also stores, are only ever loaded by float paths, so those two
 * slots land as 0: "not known", not measured.
 *
 * Not ported, and it throws rather than guessing: the rest of the table probe231 dumped (`0x0A`,
 * `0x3D` and the entries no walked list has reached), the channel-6 transfer itself (the blit records
 * `0x61`/`0x62` are counted, not moved) and the CG-ROM side of a tile upload. A record whose index is
 * not below therefore stops the walk with its address, instead of producing a plausible-looking frame.
 */

/** The DSP's own address of shared RAM (`I4 = 0x00400000`, `0x20098`, and `I1 = 0x00400000`,
 *  `0x20007`; probe227's copy trace walks `I1` from `0x400000` to `0x407743`). */
export const DSP_SHARED_BASE = 0x400000;

/** The application's dispatch table in data memory: `I14 = DM(0x00028283, I0)` at `0x200A6`,
 *  `0x2011A`, `0x20124`, `0x2068`, `0x2081F` and the rest. One 48-bit entry per index, the
 *  handler's address in its top 32 bits (probe231: `I0` indexes data-memory *words*, so entry
 *  `i` is at `0x28283 + i`; `#0x00` = `0x000200AA`, `#0x42` = `0x000207F6`, matching probe228's
 *  read of `0x282C5`, and `#0x05` = `0x0002016C`). The entries below are transcribed from the
 *  table probe231 dumped and from probe228's 141 traced dispatches. */
const HANDLERS = new Map([
  [0x00, 0x200aa],
  [0x01, 0x2010f],
  [0x02, 0x20122],
  [0x03, 0x2012a],
  [0x04, 0x20162],
  [0x05, 0x2016c],
  [0x06, 0x20177],
  [0x07, 0x20182],
  [0x08, 0x2018a],
  [0x09, 0x201a2],
  [0x37, 0x20784],
  [0x38, 0x2078e],
  [0x39, 0x20798],
  [0x3a, 0x207a2],
  [0x3b, 0x207ac],
  [0x3c, 0x207b5],
  [0x3e, 0x207ce],
  [0x3f, 0x207d8],
  [0x40, 0x207e2],
  [0x41, 0x207ec],
  [0x4e, 0x2098e],
  [0x4f, 0x20998],
  [0x42, 0x207f6],
  [0x5f, 0x20ce1],
  [0x60, 0x20cf0],
  [0x61, 0x20c98],
  [0x62, 0x20cbf],
]);

/** The blit windows the DMA records address: `0x01400000` (0x61, `0x20C98`) and `0x01400200` (0x62,
 *  `0x20CBF`, and the fill path at `0x20CC8`). Neither is modelled - the engine has no channel 6 - so
 *  reads from them are 0 and the transfers are counted, not moved. */
const BLIT_A = 0x1400000;
const BLIT_B = 0x1400200;

/** The register-write records `0x20784`-`0x207AC` and `0x207D8`: handler address -> the Voodoo
 *  register offset its delay-slot store writes. Each reads a value and the next index. */
const REG_RECORDS = new Map([
  [0x20784, 0x51],
  [0x2078e, 0x52],
  [0x20798, 0x4d],
  [0x207a2, 0x41],
  [0x207ac, 0x42],
  [0x207b5, 0x4b],
  [0x207ce, 0x43],
  [0x207d8, 0x44],
  [0x207e2, 0x4c],
  [0x207ec, 0x50],
]);

/** The two records whose delay slot writes the three-word VRAM packet instead of a register:
 *  handler address -> the word of the `0x2480200`/`0x2480400` buffer pair (`0x20996`, `0x209A0`). */
const VRAM_RECORDS = new Map([
  [0x2098e, 0x2c2],
  [0x20998, 0x4c2],
]);

/** `I7 = 0x28220` and `I6 = 0x28263` (`0x20043`/`0x20042` of the startup): the two bases these
 *  handlers address as `DM(offset, I7)` and `DM(offset, I6)`. */
const I7 = 0x28220;
const I6 = 0x28263;

/** `R1 = FEXT R1 BY 0:16 (SE)`: the 16-bit half of a packet word, sign-extended. */
const sext16 = (v) => ((v & 0x8000) ? (v | 0xffff0000) >>> 0 : v >>> 0);

/** CG ROM behind the DSP's `0x03600000` window: the source of every tile upload (`I2 =
 *  0x03600000 + value`, `0x20807`). The ROM is not in this repository, so reads return 0 and the
 *  copy is counted, not drawn. */
export const CG_ROM_BASE = 0x3600000;

/** The Voodoo register apertures the handlers write: `DM(0x02400044)`-`DM(0x02400053)` from the
 *  prefix records, and the VRAM windows `0x02480200`/`0x02480400` the tile handler uses. */
export const VOODOO_REG_BASE = 0x2400000;
export const VRAM_BASE = 0x2480000;

export class SharcApp {
  constructor() {
    /** Data memory, sparse: word address -> 32-bit value. The packet lives in shared RAM and is
     *  read through `sharedWord`, not here. */
    this.dm = new Map();
    /** Voodoo registers and VRAM, keyed by the DSP address the handler stores to. */
    this.voodoo = new Map();
    this.vram = new Map();
    /** The status word the host polls at `0x78000000`/`0x2480000`: probe211 measured
     *  `0x0FFFF03F` at rest, gaining `0x400` when the host posts a command. */
    this.status = 0x0ffff03f;
    /** Mailbox: the host's byte (what the DSP reads at `DM(0x03400000)`), the DSP's byte (what
     *  the host reads at `0x780C0003`), and the USTAT1 the program toggles. The program's only USTAT1
     *  writes are `BIT SET USTAT1 0x40`/`BIT CLEAR USTAT1 0x40` around the walk-end handler
     *  (`0x200AA`/`0x200D0`) and the bit-7 toggles (`0x20093` in the loader, `0x200D4` at the end of
     *  the application's handler), so it rests at zero. The `0x0C` an earlier revision seeded here
     *  came from probe214's read of `0x03400000`, which konppc serves from `m_dsp_comm_ppc` - the
     *  host's byte - and not from USTAT1 (`dsp_comm_sharc_r`); lane 3 measures `0x00`/`0x80`.
     *  Bit 7 is the handshake parity, toggled once per exchange (`0x200D4`) and once per walk end, so
     *  USTAT1 rests at `0x80` - the byte probe197 measured - with its low bits zero. */
    this.hostByte = 0;
    this.ustat1 = 0x80;
    this.sharcByte = 0x80; // probe197: 0x80 at rest
    /** Counters, so a run can report what was consumed rather than what was hoped for. */
    this.records = 0;
    this.tileRecords = 0;
    this.pixelsCopied = 0;
    /** The channel-6 blit records (indices 0x61/0x62): how many, and how many payload words they
     *  hand the channel. The transfer itself is not modelled. */
    this.dmaRecords = 0;
    this.dmaWords = 0;
    this.regWrites = 0;
    this.walks = 0;
    this.lastEnd = DSP_SHARED_BASE;
    /** R2/R3, which only records 5 and 4 pass between them: 5 latches the pair, 4 stores it at
     *  `I7 + 0x18`/`0x19` in its delay slots. Zero is "not known", not a measured value. */
    this.latchR2 = 0;
    this.latchR3 = 0;
    /** `R1`/`R3` as records 8 and 9 leave them: record 9's bit-3 branch reads the pair record 8
     *  selected, so the walk carries those two registers. Before either record runs they are 0,
     *  which is "not known", not a measured value. */
    this.regR1 = 0;
    this.regR3 = 0;
    /** Records the walk just consumed (including the index-0 terminator), against the cumulative
     *  `records`. */
    this.lastWalkRecords = 0;
    this.trace = [];
  }

  /** `DM(0x03400000) = USTAT1` (`0x20094`, `0x200D5`, `0x2012F`): the DSP's byte into the
   *  mailbox, which is the only thing MAME's `dsp_comm_sharc_w` writes for the host to read. */
  postStatus(bit7Toggle) {
    if (bit7Toggle) this.ustat1 ^= 0x80;
    this.sharcByte = this.ustat1 & 0xff;
    return this.sharcByte;
  }

  /** The loader's link test, `0x2007D`-`0x20095`, as the 128 exchanges it performs: the answer
   *  for the host's byte `b` is `(b & 0x80) ^ 0x80`, and the loop's index is the countdown. The
   *  host's own `0x80004590` requires `0x00, 0x81, 0x02, 0x83, ...`; this is the routine that
   *  produces it. */
  linkTestAnswer(byte) {
    return ((byte & 0x80) ^ 0x80) & 0xff;
  }

  /** A host write to mailbox lane 3 (`0x780C0003`), which `dsp_comm_sharc_r` returns from
   *  `m_dsp_comm_ppc[0]`. The application's handler (`0x20020`, `0x20021`) reads this byte,
   *  masks it to seven bits and dispatches; every path ends by storing USTAT1 into
   *  `DM(0x03400000)` with bit 7 toggled (`0x200D3`-`0x200D5`) or set (`0x200AA`-`0x200AB`). */
  hostWrite(byte) {
    this.hostByte = byte & 0xff;
    return byte;
  }

  sharedWord(shared, dspAddr) {
    const i = (dspAddr - DSP_SHARED_BASE) * 2;
    return ((shared[i] << 8) | shared[i + 1]) >>> 0;
  }

  sharedByte(shared, dspAddr) {
    return shared[(dspAddr - DSP_SHARED_BASE) * 2] | 0;
  }

  setReg(addr, value) {
    this.voodoo.set(addr, value >>> 0);
    this.regWrites += 1;
  }

  /**
   * Walk the list the host left in `shared` (the DSP's bank, i.e. the half the PowerPC is not
   * looking at - `konppc` gives the DSP `bank ^ 1`). Returns a report; throws on an index this
   * port has no handler for, naming the address, rather than skipping it.
   */
  walk(shared, start = DSP_SHARED_BASE) {
    this.walks += 1;
    const before = this.records;
    let i4 = start;
    const words = [];
    const read = () => {
      const w = this.sharedWord(shared, i4);
      words.push(w);
      i4 += 1;
      return w;
    };

    let index = read();
    // `0x200A0`: `R0 = DM(I4, M1)`, `I0 = R0`; the entry also writes `0x2400048 = R8 + 1` and
    // `0x2821F = R8` in the delay slot of its jump.
    this.setReg(VOODOO_REG_BASE + 0x48, 1);
    this.dm.set(0x2821f, 0);

    for (;;) {
      const handler = HANDLERS.get(index & 0xffff);
      if (handler === undefined) {
        this.lastWalkRecords = this.records - before;
        throw new Error(
          `sharc: index 0x${(index & 0xffff).toString(16)} at 0x${(i4 - 1).toString(16)} has no ported handler`,
        );
      }
      this.records += 1;
      this.trace.push({ at: i4 - 1, index: index & 0xffff, handler });

      if (handler === 0x200aa) {
        return this.finish(i4, this.records - before);
      }
      if (handler === 0x20122) {
        // 0x20122-0x20127: one word, the next index; `DM(0x0240004A) = R1` with R1 = 0.
        this.setReg(VOODOO_REG_BASE + 0x4a, 0);
        index = read();
        continue;
      }
      if (handler === 0x2012a) {
        // 0x2012A: six words then the next index.
        const w0 = read();
        const w1 = read();
        const w2 = read();
        const w3 = read();
        const w4 = read();
        const w5 = read();
        index = read();
        // 0x20158-0x20161: M6 = w0, M7 = w1, I1 = w2, I2 = w3; the `0xFE45` pair is -443.
        this.dm.set(0x28220, sext16(w4));
        this.dm.set(0x28221, sext16(w5));
        // The two words are `(M6 + I1, M6 - I1)` and `(M7 + I2, M7 - I2)`. Their packing was not
        // traced (boot-handshake.md §68.3), so the pair is kept as the pair.
        this.setReg(VOODOO_REG_BASE + 0x46, ((w0 + w2) << 16 | (w0 - w2)) >>> 0);
        this.setReg(VOODOO_REG_BASE + 0x47, ((w1 + w3) << 16 | (w1 - w3)) >>> 0);
        continue;
      }
      if (handler === 0x2016c) {
        // 0x2016C-0x20176: two words. `R1 = DM(M1, I4)` is pre-modify - it reads `I4 + 1` and
        // leaves I4 alone (ADSP-2106x User's Manual Figure 4.3: pre-modify does not update the
        // I register) - so the word at `I4 + 1` is the next index and the word at `I4` is the
        // exponent `R0 = DM(I4, M2)` reads, M2 = 2 consuming both.
        read(); // exponent: `F1/F2/F3 = SCALB ... BY R0` / `BY R7` (-R0), not modelled
        const nextWord = read();
        // 0x20171-0x20176: the pair the previous record left in 0x14/0x16 moves down a slot,
        // and -1.0 lands at I7 + 0x1E (`R1 = 0xBF800000` at 0x2016F, stored at 0x20173).
        this.latchR2 = this.dm.get(I7 + 0x14) || 0;
        this.latchR3 = this.dm.get(I7 + 0x16) || 0;
        this.dm.set(I7 + 0x15, this.latchR2);
        this.dm.set(I7 + 0x17, this.latchR3);
        this.dm.set(I7 + 0x1e, 0xbf800000);
        index = sext16(nextWord);
        continue;
      }
      if (handler === 0x20162) {
        // 0x20162-0x2016B: four words, two 32-bit values built high-half-first
        // (`R13 = 16`, `R1 = R1 OR LSHIFT R0 BY R13`), then the next index.
        const w0 = read();
        const w1 = read();
        const w2 = read();
        const w3 = read();
        index = read();
        const v0 = ((w0 << 16) | w1) >>> 0;
        const v1 = ((w2 << 16) | w3) >>> 0;
        // 0x2016A-0x2016B: the delay slots store the pair the previous record latched in R2/R3.
        this.dm.set(I7 + 0x18, this.latchR2);
        this.dm.set(I7 + 0x19, this.latchR3);
        // `F2 = FLOAT` / `F3 = FLOAT` hold the transform's next pair; there is no float file in
        // this port, so the pair is only recorded.
        this.trace[this.trace.length - 1].record = { f2: v0, f3: v1 };
        continue;
      }
      if (handler === 0x20177) {
        // 0x20177-0x20181: three 16-bit values, then the next index; `F0/F1/F2 = FLOAT Rn BY R14`
        // with `R14 = 0xFFFFFFF1` (-15) is the scaling, and the raw words go below I7.
        const w0 = read();
        const w1 = read();
        const w2 = read();
        index = read();
        this.dm.set(I7 - 0x20, sext16(w0));
        this.dm.set(I7 - 0x1f, sext16(w1));
        this.dm.set(I7 - 0x1e, sext16(w2));
        continue;
      }
      if (handler === 0x20182) {
        // 0x20182-0x20189: two 16-bit values and the next index.
        const w0 = read();
        const w1 = read();
        index = read();
        this.dm.set(I7 - 0x0d, sext16(w0));
        this.dm.set(I7 - 0x0c, sext16(w1));
        continue;
      }
      if (handler === 0x2018a) {
        // 0x2018A-0x201A1: three words - the packed word (`R12`), the value (`R11`) and the next
        // index (`R0`, moved to `I0` at 0x2018F).
        const w0 = read();
        const w1 = read();
        const w2 = read();
        // 0x2018B: `R3 = FEXT R12 BY 3:2` - bits 4..3, the pair selector.
        const sel = (w0 >> 3) & 3;
        // 0x2018C/0x2018D: `R2 = FEXT R12 BY 5:11 (SE)` then `R2 = R2 + R2`; `R1 = DM(0x05, I6)`
        // is the scale the FLOATs use, and it is `R1`'s value only for selector 0.
        const doubled = (((sext16(w0) >> 5) * 2) >>> 0);
        this.regR1 = this.dm.get(I6 + 5) >>> 0;
        let r2 = doubled;
        // 0x20192-0x20198: the cascade. Selector 0 jumps straight to the stores with the scale and
        // the doubled field still in R1/R2; selector 1 takes the first pair; 2 and 3 fall through to
        // `0x20198`'s `R1 = 0x242A7`, which overwrites `0x20196`'s `0x24235` and leaves `0x20197`'s
        // `0x24573` as the second word. The decrements also leave `R3` at 1 only for selector 3.
        if (sel === 1) {
          this.regR1 = 0x24266;
          r2 = 0x245c1;
        } else if (sel >= 2) {
          this.regR1 = 0x242a7;
          r2 = 0x24573;
        }
        this.regR3 = sel === 3 ? 1 : 0;
        // 0x2018F/0x20190: the value goes to `I6 - 0x14` sign-extended from its low half; 0x20191
        // stores the third word at `I6 - 0x15`.
        this.dm.set(I6 - 0x14, sext16(w1));
        this.dm.set(I6 - 0x15, w2 >>> 0);
        // 0x20199/0x2019A: the selected pair at `I7 - 9`/`I7 - 8`.
        this.dm.set(I7 - 9, this.regR1);
        this.dm.set(I7 - 8, r2 >>> 0);
        // 0x201A0/0x201A1, the jump's two delay slots: `FEXT R12 BY 0:3` twice.
        this.dm.set(I7 - 0x0b, w0 & 7);
        this.dm.set(I7 - 0x0a, w0 & 7);
        this.trace[this.trace.length - 1].record = { sel, pair: [this.regR1, r2 >>> 0] };
        index = w2;
        continue;
      }
      if (handler === 0x201a2) {
        // 0x201A2-0x201BB: two words - the packed word (`R12`) and the next index (`R0`, moved to
        // `I0` at 0x201A4).
        const w0 = read();
        const w1 = read();
        // 0x201A3/0x201A5: bit 3 breaks to the stores; when it is clear, `0x201A8`/`0x201A9`
        // overwrite `0x201A6`/`0x201A7`, so the pair that survives is 0x2466D/0x24727. When bit 3
        // is set nothing is loaded and `R1`/`R3` are whatever record 8 left.
        if (((w0 >> 3) & 1) === 0) {
          this.regR1 = 0x2466d;
          this.regR3 = 0x24727;
        }
        // 0x201AF-0x201B8: `DM(-0x07, I7) = R7`, `DM(-0x06, I7) = R2` (bits 2..0, `FEXT R12 BY 0:3`),
        // `DM(0x0E, I7) = R6`, `DM(-0x05, I7) = R1`, `DM(-0x04, I7) = R3`, `DM(-0x03, I7) = R14`
        // (loaded from `DM(0x04, I6)` at 0x201B5). R6 and R7 come from the float paths this port
        // does not model, so those two slots get 0 - not known, not measured.
        this.dm.set(I7 - 7, 0);
        this.dm.set(I7 - 6, w0 & 7);
        this.dm.set(I7 + 0x0e, 0);
        this.dm.set(I7 - 5, this.regR1);
        this.dm.set(I7 - 4, this.regR3);
        this.dm.set(I7 - 3, this.dm.get(I6 + 4) >>> 0);
        index = w1;
        continue;
      }
      if (handler === 0x2010f) {
        // 0x2010F-0x20117: three 32-bit values, a 16-bit one, the next index.
        const w0 = read();
        const w1 = read();
        const w2 = read();
        const w3 = read();
        const w4 = read();
        const w5 = read();
        const w6 = read();
        index = read();
        const p1 = ((w0 << 16) | w1) >>> 0;
        const p3 = ((w3 << 16) | w4) >>> 0;
        const p4 = ((w5 << 16) | w6) >>> 0;
        // 0x2011B-0x20120 write 0x44 = p3, 0x52 = p1, 0x4C = p2, 0x49 = 0, and the delay slots
        // overwrite 0x4C with 0 and 0x44 with p4.
        this.setReg(VOODOO_REG_BASE + 0x44, p3);
        this.setReg(VOODOO_REG_BASE + 0x52, p1);
        this.setReg(VOODOO_REG_BASE + 0x4c, w2);
        this.setReg(VOODOO_REG_BASE + 0x49, 0);
        this.setReg(VOODOO_REG_BASE + 0x4c, 0);
        this.setReg(VOODOO_REG_BASE + 0x44, p4);
        continue;
      }
      if (REG_RECORDS.has(handler)) {
        // 0x20784-0x207AC and 0x207D8: a 32-bit value built high-half-first (`R1 = R1 OR LSHIFT R0
        // BY 16`), then the next index (`I0 = R0`); each handler waits on `IRPTL` bit 17
        // (`BIT TEST IRPTL 0x00020000`) before its store, which has no model here because this
        // port runs no interrupt the pointer could be waiting for. 0x3B (0x207AC) reads the value
        // as one whole word instead: `R1 = DM(I4, M1)` with no high-half composition.
        const w0 = read();
        const w1 = read();
        const value = handler === 0x207ac ? w0 : (((w0 << 16) | w1) >>> 0);
        const next = handler === 0x207ac ? w1 : read();
        this.setReg(VOODOO_REG_BASE + REG_RECORDS.get(handler), value);
        index = next;
        continue;
      }
      if (handler === 0x20ce1 || handler === 0x20cf0) {
        // 0x20CE1 (0x5F) and 0x20CF0 (0x60): two words then the next index.
        const edge = handler === 0x20ce1 ? 0x15 : 0x14;
        const w0 = read();
        const w1 = read();
        const next = read();
        const start = this.dm.get(I7 - edge) >>> 0;
        if ((((w0 + w1) >>> 0) < start)) {
          // 0x20CE5/0x20CF4 jump to a dispatch on `I0`, the *current* index (set at 0x200A0), so the
          // walk would run this same record forever.
          throw new Error(
            `sharc: index 0x${(index & 0xffff).toString(16)} at 0x${(i4 - 3).toString(16)}: range ` +
            `0x${(w0 + w1).toString(16)} ends below 0x${start.toString(16)}, and 0x${handler.toString(16)} ` +
            're-dispatches its own index there',
          );
        }
        // 0x20CEA/0x20CF9 read a word from the blit window (`0x01400000`/`0x01400200` + w0) into
        // `I7 - 0x17`/`-0x16`, and 0x20CED/0x20CFC store w0 at `I7 - 0x15`/`-0x14`. The window is not
        // modelled, so the word is 0.
        this.dm.set(I7 - (edge + 2), 0);
        this.dm.set(I7 - edge, w0);
        index = next;
        continue;
      }
      if (handler === 0x20c98 || handler === 0x20cbf) {
        // 0x20C98 (0x61) and 0x20CBF (0x62): the channel-6 blit.
        const pairs = handler === 0x20cbf;
        const base = pairs ? BLIT_B : BLIT_A;
        const edge = pairs ? 0x14 : 0x15;
        const at = i4 - 1;
        const start = this.dm.get(I7 - edge) >>> 0;
        const w0 = read();
        if (start > w0) {
          // 0x20C9D/0x20CC4: the `GT` path skips the length read, leaving `R12` as the blit address
          // `0x01400000 + w0`, which 0x20CA4 then halves into a count. That is an address used as a
          // length, and no list this engine has walked takes it.
          throw new Error(
            `sharc: index 0x${(index & 0xffff).toString(16)} at 0x${at.toString(16)}: range start ` +
            `0x${w0.toString(16)} is below 0x${start.toString(16)}, the branch that treats an address as a length`,
          );
        }
        const w1 = read();
        if (pairs) {
          // 0x20CCE-0x20CD1: four more words; 0x20CCB/0x20CCC/0x20CCF leave `R13 = w1/2 - 2`, and the
          // `LCNTR = R13, DO (0x20CD7)` loop takes two words per pass (0x20CD5/0x20CD6), so the payload
          // is `w1 - 4` words and the next index is `w1 + 3` words from this record's index word.
          read(); // w2, the index into the 0x282EF data block
          read(); // w3
          const w4 = read();
          const w5 = read();
          // 0x20CD2 composes the first pair high-half-first; each pass of 0x20CD5-0x20CD7 composes the
          // next one the same way, so `last` is what `R1` holds when the loop falls out.
          let last = (((w4 << 16) | w5) >>> 0);
          for (let k = 0; k < (w1 >> 1) - 2; k += 1) {
            const hi = read();
            const lo = read();
            last = (((hi << 16) | lo) >>> 0);
          }
          // 0x20CC9: the fill loop's `R0 = R0 + 1` per pass leaves `w0 + 1` in the shared slot.
          this.dm.set(I7 - edge, (w0 + 1) >>> 0);
          // 0x20CDF/0x20CE0: `R14 = MAX(R14, R1)` (the ALU's signed max, taken here as signed because
          // both operands are addresses) stored back at `I7 - 0x16`, which 0x20CC2 reloads on the next
          // `0x62` record.
          const prev = (this.dm.get(I7 - (edge + 2)) >>> 0) | 0;
          const cand = last | 0;
          this.dm.set(I7 - (edge + 2), (prev > cand ? prev : cand) >>> 0);
        } else {
          read(); // w2, the index into the 0x282EF data block
          read(); // w3
          // 0x20CA2: the same fill leaves `w0 + 1`; 0x20CB0-0x20CB6 then write the channel's
          // registers (`DM(0x1C)` = 0, `DM(0x45)` = I4, `DM(0x47)` = w1 - 2, `DM(0x42)` = w1/2 - 1,
          // `DM(0x1C)` = 0x341). The transfer itself is not modelled.
          this.dm.set(I7 - edge, (w0 + 1) >>> 0);
          // 0x20CB7: `MODIFY(I4, M6)` with `M6 = w1 - 2` steps over the payload without reading it.
          i4 += Math.max(0, w1 - 2);
          this.dm.set(0x1c, 0);
          this.dm.set(0x45, i4 >>> 0);
          this.dm.set(0x47, Math.max(0, (w1 - 2) >>> 0));
          this.dm.set(0x42, Math.max(0, ((w1 >> 1) - 1) >>> 0));
          this.dm.set(0x1c, 0x341);
        }
        this.dmaRecords += 1;
        this.dmaWords += Math.max(0, w1 - 2);
        this.trace[this.trace.length - 1].record = { dma: true, start: w0, words: w1, base };
        index = read();
        continue;
      }
      if (VRAM_RECORDS.has(handler)) {
        // 0x2098E-0x20997 and 0x20998-0x209A1: the same three words as the register records, but
        // the delay-slot store lands in the packet buffers at `0x24802C2`/`0x24804C2` (0x20996,
        // 0x209A0). 0x2099B also clears R2, which nothing this port models reads.
        const w0 = read();
        const w1 = read();
        const w2 = read();
        this.vram.set(VRAM_BASE + VRAM_RECORDS.get(handler), (((w0 << 16) | w1) >>> 0));
        index = w2;
        continue;
      }
      if (handler === 0x207f6) {
        // 0x207F9-0x2080B: the 14-word tile record.
        const w0 = read();
        const w1 = read();
        const w2 = read();
        const w3 = read();
        const w4 = read();
        const w5 = read();
        const w6 = read();
        const w7 = read();
        const w8 = read();
        const w9 = read();
        const w10 = read();
        const w11 = read();
        const w12 = read();
        index = read();
        const p1 = ((w0 << 16) | w1) >>> 0;
        const p2 = ((w2 << 16) | w3) >>> 0;
        const p3 = ((w4 << 16) | w5) >>> 0;
        const src = (CG_ROM_BASE + (((w6 << 16) | w7) >>> 0)) >>> 0;
        const dst = ((w8 << 16) | w9) >>> 0;
        const stride = w10 & 0xff;
        const width = (w11 & 0xff) + 1; // `R3 = FEXT 0:8` then `R3 = R3 + 1` at 0x2080C
        const height = (w11 >> 8) & 0xff; // `R0 = FEXT 8:8` at 0x2080B
        const format = w12 & 0xffff;
        // 0x20801-0x20803: the three parameters to the VRAM window at 0x24802C0.
        this.vram.set(VRAM_BASE + 0x2c0, p1);
        this.vram.set(VRAM_BASE + 0x2c1, p2);
        this.vram.set(VRAM_BASE + 0x2c3, p3);
        this.tileRecords += 1;
        // 0x20811-0x2081B: the byte path copies `height` rows of `width` pixels, each row
        // `M7 = 0x80` words further on, each pixel `M6 = stride` words apart. The source is the
        // CG ROM, which is not in this repository, so the copy moves zeros and is counted.
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const at = (dst + y * 0x80 + x * Math.max(1, stride)) >>> 0;
            this.vram.set(VRAM_BASE + (at & 0xfffff), 0);
          }
        }
        this.pixelsCopied += width * height;
        this.trace[this.trace.length - 1].record = { src, dst, stride, width, height, format };
        continue;
      }
      throw new Error(`sharc: handler 0x${handler.toString(16)} is not ported`);
    }
  }

  /** `0x200AA`-`0x200D5`, the walk's end handler, as the mailbox sees it: `BIT SET USTAT1 0x40` and the
   *  `DM(0x03400000) = USTAT1` store at `0x200AB`, `BIT CLEAR USTAT1 0x40` at `0x200D0`, then the
   *  `0x200D4` `BIT TOGGLE USTAT1 0x80` and the `0x200D5` store. The host therefore sees two posts per
   *  run - `0xC0`/`0x40` with bit 6 set, then `0x80`/`0x00` - and the byte the host reads after it is
   *  `0x80`/`0x00`, the alternation probe197/198 measured. */
  endHandler() {
    this.ustat1 |= 0x40;    // 0x200AA
    this.postStatus(false); // 0x200AB: DM(0x03400000) = USTAT1, bit 6 set
    this.ustat1 &= ~0x40;   // 0x200D0
    this.postStatus(true);  // 0x200D4/0x200D5: toggle bit 7, store
    return this.sharcByte;
  }

  /** 0x200AA-0x200D5: the idle handler. `DM(0x407FF2) = 0xEEE0`, the sync helper, eight words
   *  from `0x2480053` into `0x400012` and the status word into `0x400010`, then `RTI (DB)`. */
  finish(i4, walkRecords = this.records) {
    this.dm.set(0x407ff2, 0xeee0);
    this.dm.set(0x400010, this.status);
    for (let i = 0; i < 8; i += 1) {
      this.dm.set(0x400012 + i, this.vram.get(VRAM_BASE + 0x53 + i) || 0);
    }
    this.endHandler();
    this.lastEnd = i4;
    this.lastWalkRecords = walkRecords;
    return {
      records: walkRecords,
      tileRecords: this.tileRecords,
      pixelsCopied: this.pixelsCopied,
      dmaRecords: this.dmaRecords,
      dmaWords: this.dmaWords,
      regWrites: this.regWrites,
      end: i4,
    };
  }
}

export default SharcApp;
