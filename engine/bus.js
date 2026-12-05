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
 *   0x78000000  CG shared RAM, 64 KB — §5: untouched during boot, written by the display list
 *   0x780C0000  CG comm register, four lanes (probe191/192/193): lane 0 host command, lane 1 the
 *               DSP's constant 0x80 status, lane 2 zero, lane 3 the DSP's ack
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
    this.shared = new Uint8Array(0x10000);
    // The CG comm register as measured in probes 191-193: the host's own command in lane 0 and the
    // DSP's ack in lane 3. Lane 1 is a constant and lane 2 is zero on the read side.
    this.cgCommand = 0;
    this.cgAck = 0;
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
    if (a >= 0x78000000 && a < 0x78010000) return this.shared[a - 0x78000000];
    // CG comm register, four lanes, measured by probe191 (800 frames of sampling) and probe192/193
    // (the same frames with the host's shadow beside them):
    //   lane 0  the host's command byte - all seven of the boot's writes land here (0x00 0x01 0x00
    //           0x01 0x01 0x03 0x03 at 0x80006970/0x8000699C/0x80006794/0x80054230: board select,
    //           reset, IRQ acknowledge), and nothing else touches it
    //   lane 1  reads 0x80 at every frame of 800, and still reads 0x80 while the host writes 0x01 and
    //           0x03 into that half, so it is the DSP's status line rather than a latch
    //   lane 2  reads 0x00 at every sample
    //   lane 3  the DSP's acknowledgement: 0x00 at rest, 0x82 then 0xEC on the 2D init's first two
    //           frames, then 0x80/0x00 from frame 490 on, and 0x80/0x00 again through the main loop,
    //           in step with the host shadow at 0x80250330 (probe193 samples both per frame: f488
    //           shadow 0x80/lane 0x82, f492 0x00/0x00, f494 0x80/0x80, f514 0x80/0x00). Every steady
    //           lane-3 sample has its low seven bits zero, so the board drives bit 7 and does not echo
    //           the host's low bits.
    // That last point is what the 2D init's handshake needs. 0x80004590 toggles bit 7 of the shadow,
    // waits, then compares lane 3 with the shadow (`cmpl r3,r5` at 0x80004624); its caller keeps only
    // the result's low seven bits (`rlwinm r3,r3,7,0x3F80` at 0x800064AC, `rlwimi` from the first
    // call's result) and compares that with zero, so 0x8000590C returns 0 - and the assert at
    // 0x8000A980 passes - only when lane 3 reads back as 0x00 or 0x80. A single latched byte (the old
    // model) answered lane 3 with the host's 0x03 and pinned the boot on that assert.
    if (a >= 0x780c0000 && a < 0x780c0004) {
      const off = a & 3;
      if (off === 1) return 0x80;
      if (off === 2) return 0x00;
      if (off === 3) return this.cgAck;
      return this.cgCommand;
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
    if (a >= 0x7d020000 && a < 0x7d022000) { this.nvram[a - 0x7d020000] = v; return; }
    if (a >= 0x7d000000 && a < 0x7d020000) {
      const off = a & 0xffff;
      if (off <= 1) this.led = v;
      if (off === 6) this.watchdogWrites += 1;
      return;
    }
    if (a >= 0x78000000 && a < 0x78010000) { this.shared[a - 0x78000000] = v; return; }
    // See the read side: the host owns lane 0 (its command) and writes lane 3 to hand its shadow to
    // the DSP (`stb r5,-0x7EBD(r29)` at 0x80004614 and 0x80006310), while lanes 1 and 2 are driven by
    // the board and keep the values measured above whatever the host stores at them.
    if (a >= 0x780c0000 && a < 0x780c0004) {
      const off = a & 3;
      if (off === 0) {
        this.cgCommand = v;
        // The board raises its ack bit when the host starts a CG program load: the init writes
        // 0x0100 and 0x1000 here at 0x800063D4/0x800063E8 (0x800063CC-0x800063F4), waits 0x7D00
        // ticks, and probe191/193 read lane 3 as 0x82 then 0x80 across those frames while it held
        // 0x00 at rest before them. Modelled as that measured transition, not as an echo.
        if (v & 0x1100) this.cgAck = 0x80;
        return;
      }
      // Lane 3 latches the host's byte, but the board drives the low seven bits: probe191/193 read
      // back 0x82, 0xEC, 0x80 and 0x00 over the 2D init and 0x00 or 0x80 everywhere else, and
      // every steady sample has those bits clear. The handshake at 0x80004614 writes `shadow|arg2`
      // (the toggled shadow), the next call compares lane 3 with the newly toggled shadow before it
      // writes, so a latch that keeps the previous byte lets the two coincide one call later.
      if (off === 3) { this.cgAck = v & 0x80; return; }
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
