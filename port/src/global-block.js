/**
 * The boot's global block: `[r2+4]`, the structure the image reaches through r2 from almost
 * everywhere.
 *
 * The port needed it as real storage rather than as ad-hoc fields on the settings state, because
 * the init sequence now leaves values in it that later routines read back: `0x8008A78C` clears
 * global+0x13 and zeroes the queue head/tail at +0x100/+0x104, `0x80050A28` writes twelve geometry
 * halfwords at +0x330..+0x348 and the flags at +0x304 and +0x34A, and the frame code reads the
 * queue straight out of it. Keeping one array means those writes are observable in one place
 * instead of being scattered across the port's state object.
 *
 * Offsets any routine has been seen to touch so far (disassembly plus `probe50`-`probe52`):
 * 0x00 boot-complete flag, 0x0B the CG control byte, 0x0E, 0x11, 0x13, 0x18, 0x2C, 0x3C, 0x51,
 * 0x60-0x6A the settings bytes, 0x100/0x104 queue head/tail, 0x10A, 0x114-0x120, 0x304,
 * 0x330-0x34A the 2D geometry and flags.
 *
 * `GLOBAL_BLOCK_BYTES` is a working size, not a measurement: the highest offset seen is 0x34A, and
 * nothing establishes where the block ends.
 */

export const GLOBAL_BLOCK_BYTES = 0x400;

export class GlobalBlock {
  bytes = new Uint8Array(GLOBAL_BLOCK_BYTES);

  read8(offset) {
    return this.bytes[this.#check(offset)];
  }

  write8(offset, value) {
    this.bytes[this.#check(offset)] = value & 0xff;
  }

  read16(offset) {
    const at = this.#check(offset, 2);
    return ((this.bytes[at] << 8) | this.bytes[at + 1]) & 0xffff;
  }

  write16(offset, value) {
    const at = this.#check(offset, 2);
    this.bytes[at] = (value >>> 8) & 0xff;
    this.bytes[at + 1] = value & 0xff;
  }

  read32(offset) {
    const at = this.#check(offset, 4);
    return (
      ((this.bytes[at] << 24) |
        (this.bytes[at + 1] << 16) |
        (this.bytes[at + 2] << 8) |
        this.bytes[at + 3]) >>>
      0
    );
  }

  write32(offset, value) {
    const at = this.#check(offset, 4);
    this.bytes[at] = (value >>> 24) & 0xff;
    this.bytes[at + 1] = (value >>> 16) & 0xff;
    this.bytes[at + 2] = (value >>> 8) & 0xff;
    this.bytes[at + 3] = value & 0xff;
  }

  /** Offsets outside the block are a bug in the port, not a machine behaviour. */
  #check(offset, width = 1) {
    if (offset < 0 || offset + width > GLOBAL_BLOCK_BYTES) {
      throw new RangeError(`global block: 0x${offset.toString(16)} +${width} is outside 0x400`);
    }
    return offset;
  }
}
