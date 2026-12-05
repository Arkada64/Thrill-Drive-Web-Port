/**
 * The Konami GN676 LAN board's two register windows, as far as the boot's init call at `0x80002268`
 * touches them.
 *
 * MAME puts `konami_gn676_lan` on this board (`thrilldgkk` is `hornet_lan`), and the device serves
 * two 64 KB windows above the sysreg block:
 *
 *   0x7D040000-0x7D04FFFF   LANC1   the local-port control/status block
 *   0x7D050000-0x7D05FFFF   LANC2   the packet register file
 *
 * and its reset line is emitted by the sysreg write block: offset 4 bit 6 is COMRES, which is what
 * `0x8000D138` toggles first (`andi. r5,r5,0x00BF` then `ori r5,r5,0x0040`, both stored to
 * `0x7D010004`). The same offset 4 carries the ADC12138's CS/CONV/DI/SCLK in bits 3..0, so the two
 * devices share the register and a write has to reach both (`sysreg.js`).
 *
 * What the machine does with each window, measured (`probe 85`, `probe 86`, frames 460-700 of the
 * same boot):
 *
 *   0x7D040040  reads 0x40 from frame 460 until the COMRES pulse and 0x60 from frame 558 on
 *               (frames 558-660 in probe 85), then 0x40 again by frame 694 - the main loop's own
 *               traffic, after this call. So bit 6 is set in every reading and bit 5 is the line
 *               the reset pulse raises: the poll at `0x8000D190` tests bit 5 and the one at
 *               `0x8000D1D8` tests bit 6, and on this cabinet both pass on the first read.
 *   0x7D040020  reads 0xFF at every frame, before and after `0x8000D138` stores 0 then 0x80 into
 *               it. LANC1's read side is a status block, not a register file: `+0x40` is the one
 *               offset with state, and every other offset answers 0xFF.
 *   0x7D050000  is a register file. `0x8000D0E0`'s ten bytes are still readable at frame 694
 *               (`+0x04 = 01`, `+0x05 = 00`, `+0x0B = 20`, `+0x1C = 01`, `+0x1D = FC`), and only
 *               the four bytes at `+0x0C..+0x0F` differ from what it wrote, because the main loop
 *               reuses them (`probe 85` reads 0x04/0x08 alternating there).
 *
 * This is a stub with measured values, not the device: no packet is sent, no receive queue is
 * modelled, and nothing outside the two boot writes above is known. It is deliberately small - the
 * point of it is that the boot's poll has a byte to read and the configuration has somewhere to go,
 * so the routine can be run rather than simulated.
 */

/** `0x7D040000-0x7D04FFFF`: LANC1, the local-port control/status block. */
export const LANC1 = Object.freeze({ base: 0x7d040000, end: 0x7d04ffff });

/** `0x7D050000-0x7D05FFFF`: LANC2, the packet register file. */
export const LANC2 = Object.freeze({ base: 0x7d050000, end: 0x7d05ffff });

/**
 * The status byte the handshake polls: `lbz r4,-0x2F00(r28)` with `r28 = li 0x7D040000 +
 * addic 0x2F40`, i.e. `0x7D042F40 - 0x2F00 = 0x7D040040`.
 *
 * The two tests are `rlwinm r4,r4,28,28,31` then `mtcrf 1,r4`, which puts the byte's high nibble in
 * CR7's condition bits (bit 7 -> LT, bit 6 -> GT, bit 5 -> EQ, bit 4 -> SO):
 *
 *   8000d1a0  beq    cr7,0x8000d1cc   ; bit 5 set  -> the port is up, skip the wait loop
 *   8000d1e8  bgt    cr7,0x8000d218   ; bit 6 set  -> the same for the second poll
 *
 * and `probe 85` reads 0x60 after the pulse, so both bits are set and neither loop spins.
 */
export const LANC1_STATUS = LANC1.base + 0x40;

/** Bit 5 of that byte: clear while COMRES holds the board in reset, set once it is released. */
export const LANC1_READY_BIT = 0x20;

/** Bit 6: set in every reading probe 85 took, before and after the pulse. */
export const LANC1_ALWAYS = 0x40;

/** The byte `0x8000D138` stores twice: `stb r29,-0x2F20(r28)` = 0, then `li 0x80` (0x7D040020). */
export const LANC1_CONTROL = LANC1.base + 0x20;

/**
 * COMRES: sysreg write offset 4, bit 6. Cleared (`andi. 0x00BF`) and then set (`ori 0x40`) by
 * `0x8000D138`, with the shadow byte at `global+0x08` carried along by both stores.
 */
export const LANC_COMRES = Object.freeze({ address: 0x7d010004, bit: 0x40 });

/** The value every unmodelled LANC1 offset answers, as measured at `+0x20`. */
const LANC1_IDLE = 0xff;

export class LanBoard {
  constructor() {
    // LANC2's register file. The device's own registers above +0x1E are not known, and the boot
    // does not read them; the file is the size of the window so any offset the ROM uses is valid.
    this.lanc2 = new Uint8Array(LANC2.end - LANC2.base + 1);
    // Before the pulse: bit 6 only (probe 86 reads 0x40 at frames 522-556).
    this.status = LANC1_ALWAYS;
    // The line's last level. `0` so the routine's first `ori 0x40` store is a rising edge; the
    // ADC writes the byte constantly with bit 6 clear, which is what the machine sees too.
    this.comres = 0;
    // The last byte stored into LANC1+0x20. The machine does not read it back (0xFF at every
    // frame), so this is a record of the store rather than device state.
    this.control = 0;
    this.controlWrites = 0;
  }

  /** COMRES from the sysreg write block. A rising edge releases the board's reset bit. */
  setComres(level) {
    if (level !== 0 && this.comres === 0) this.status |= LANC1_READY_BIT;
    this.comres = level === 0 ? 0 : 1;
  }

  read8(address) {
    if (address >= LANC1.base && address <= LANC1.end) {
      const offset = address - LANC1.base;
      return offset === LANC1_STATUS - LANC1.base ? this.status : LANC1_IDLE;
    }
    if (address >= LANC2.base && address <= LANC2.end) return this.lanc2[address - LANC2.base];
    throw new RangeError(`LanBoard.read8: 0x${address.toString(16)} is not a LAN window`);
  }

  write8(address, value) {
    if (address >= LANC1.base && address <= LANC1.end) {
      // Accepted and dropped, exactly as measured: the read side does not show it.
      if (address === LANC1_CONTROL) {
        this.control = value & 0xff;
        this.controlWrites += 1;
      }
      return;
    }
    if (address >= LANC2.base && address <= LANC2.end) {
      this.lanc2[address - LANC2.base] = value & 0xff;
      return;
    }
    throw new RangeError(`LanBoard.write8: 0x${address.toString(16)} is not a LAN window`);
  }
}
