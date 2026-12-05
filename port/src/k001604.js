/**
 * K001604 register file (0x74000000-0x740000FF) — port stub.
 *
 * The chip itself is not emulated: this is the register window the game writes to, with the
 * one read the game makes answered. Everything here comes from `tools/ghidra/k001604-map.md`
 * §3 (exact per-offset directions, 108 writes / 2 reads) and §9 (dynamic confirmation on the
 * running game).
 *
 * 25 offsets are touched: 0x00 02 04 06 08 0A 0C 0E 12 14 16 20 22 24 26 28 2A 2C 30 32 34
 * 36 52 54 56. Only 0x16 is read (two `lhz` in `FUN_000540e4` at 0x54100/0x5412c); every
 * other access in the whole image is a store, which the live census confirms — a boot run
 * sees zero reads at any offset, and the poll run sees only the 0x16 half.
 *
 * The register is a 16-bit port (`sth`/`lhz` only), so odd offsets are a bus error.
 */

/** Register window as MAME maps it: 0x74000000-0x740000FF, 8-bit offset decode. */
export const K001604_REGS = Object.freeze({ base: 0x74000000, end: 0x740000ff });

/**
 * The one dword of this window the chip answers instead of the game's writes: 0x14.
 *
 * `k037122.cpp:245` is explicit -
 *
 *     uint32_t k037122_device::reg_r(offs_t offset)
 *     {
 *         switch (offset)
 *         {
 *             case 0x14/4:
 *                 return 0x000003fa;
 *         }
 *         return m_reg[offset];
 *     }
 *
 * - so a dword read of 0x14 is the constant 0x000003FA, whatever was written there. Both dumps
 * hold exactly that: `f420_regs.hex` and `f460_regs.hex` have +0x14 = 000003FA, and nothing in the
 * image stores to 0x10-0x1F at all (`probe 75` traces 24 writes, none of them below 0x20).
 *
 * The port models the window as 16-bit halves, so the dword becomes 0x14 = 0x0000 and
 * 0x16 = 0x03FA. That second halfword is what `FUN_000540e4` polls at 0x80054100/0x8005412c, and on
 * MAME the answer really is 0x03FA - this port used to answer 0x3F7 there to make that poll take its
 * exit, which was an assumption about the hardware that the device source does not support.
 */
export const READ_ONLY_HALVES = Object.freeze({ 0x14: 0x0000, 0x16: 0x03fa });

export class K001604RegFile {
  /** Last 16-bit write per offset; nothing in the game reads these back. */
  regs = new Uint16Array(0x100);

  /**
   * The halves in `READ_ONLY_HALVES` answer their constant; every other offset answers its latched
   * write.
   *
   * Latching the rest is only so a trace or a debug view has something to show, plus the 2D
   * renderer and the register checks, which read back what the boot wrote.
   */
  read16(offset) {
    if (offset & 1) throw new RangeError(`K001604: 0x${offset.toString(16)} is an odd 16-bit offset`);
    const constant = READ_ONLY_HALVES[offset];
    return constant === undefined ? this.regs[offset] : constant;
  }

  /**
   * Latches a 16-bit write. The read-only halves latch too but never answer it, exactly as the
   * device's `reg_w` stores into `m_reg` while `reg_r` overrides the read.
   *
   * 0x60 and 0x6C are the offsets that are never written at all: no store in the image has
   * displacement 0x40D0/0x40DC, no pointer supplies one, and the live run confirms it. They
   * therefore stay 0, the FG/BG layers stay disabled (`draw_front_layer()` returns unless bit
   * 31 of 0x60 is set), and the correct output for this game is Voodoo-only: the 2D renderer
   * draws nothing.
   */
  write16(offset, value) {
    if (offset & 1) throw new RangeError(`K001604: 0x${offset.toString(16)} is an odd 16-bit offset`);
    this.regs[offset] = value & 0xffff;
  }
}
