/**
 * M48T58Y Timekeeper RTC/NVRAM: 8 KB of battery-backed RAM at 0x7D020000-0x7D021FFF.
 *
 * Evidence for the window: `hornet.cpp` line 958 in the MAME driver —
 * `map(0x7d020000, 0x7d021fff).rw("m48t58", FUNC(timekeeper_device::read),
 * FUNC(timekeeper_device::write))  // M48T58Y RTC/NVRAM` — and the boot itself, which reads
 * it in the gate at 0x80046754 (`boot-handshake.md` §7).
 *
 * The RTC registers live at the top of the device (0x1FF0-0x1FFF per `timekpr.cpp`), so the
 * whole range the boot looks at is plain NVRAM.
 *
 * Contents: the ROM set ships the factory image `gk713ka_m48t58y.35d` (8 KB, sha1
 * 0617e2e2a0078854e2344412f8c4fbee22452ba1), which begins with the ID string "GK713" and has
 * zeros where the boot's checksum words go. That is what this stub starts from - no values are
 * invented here. The words are filled in by the game's own routine `FUN_000469DC`, which
 * recomputes the three block sums and stores their complements (`initialiseTimekeeper` in
 * `boot.js`), exactly as the cabinet does whenever it writes settings.
 *
 * Nothing reads this region before that: the only accesses in the boot path are the gate at
 * 0x80046754 and that writer, so the stub is byte storage with no protection logic.
 *
 * Freshness, since the rest of the port has to agree with it: this image is the port's definition of
 * a blank NVRAM, and it is **0x00**, not 0xFF - only 0x00-0x0F are set, and the record area
 * 0x20-0x57 and the RTC registers from 0x1FF0 are zero in the shipped file. `nvram-settings.js`'s
 * RAM buffers start zero for the same reason.
 *
 * A booted cabinet has different contents, and those are measured too: pass the 8 KB image to the
 * constructor (`port/fixtures/thrilldgkk-m48t58.bin`, a frozen copy of MAME's nvram file with its
 * provenance and sha256 in that directory's README). The settings record the boot works
 * on is read straight out of this window (`readSettingsRecord`), so the image a caller supplies
 * decides it - see `createSettingsState` in `boot.js`.
 */

export const TIMEKEEPER = Object.freeze({ base: 0x7d020000, end: 0x7d021fff, size: 0x2000 });

/**
 * First 16 bytes of the factory image: "GK713" plus the 8-byte board ID that follows it.
 * Everything else in the factory image is zero, which is why the checked blocks below sum to
 * zero and their complements are 0xFFFF.
 */
const ID_HEADER = [
  0x47, 0x4b, 0x37, 0x31, 0x33, 0x00, 0x00, 0x00, 0x19, 0x98, 0x4b, 0x2a, 0x41, 0x00, 0xa8, 0xc1,
];

/** Where the boot's gate keeps its three checksum words. */
export const CHECKSUM_WORDS = Object.freeze([0x10, 0x12, 0x14]);

/**
 * The three block sums the gate at 0x80046754 verifies, as `[offset, length]` from the start
 * of the window. `lhz`/`lbzu` in the disassembly: 0x7D020020, 0x7D020058, 0x7D0205F8.
 */
export const CHECKSUM_BLOCKS = Object.freeze([
  [0x20, 56],
  [0x58, 1440],
  [0x5f8, 1472],
]);

export class Timekeeper {
  /** 8 KB: the factory image, or `image` when a caller supplies a cabinet's saved NVRAM. */
  bytes = new Uint8Array(TIMEKEEPER.size);

  /**
   * `image` is the whole 8 KB window, as MAME writes it to `nvram/<driver>/m48t58`. The factory
   * image is the default because it is what the ROM set ships; a booted cabinet's bytes are a
   * different, also measured, starting point (see `createSettingsState` in `boot.js`).
   */
  constructor(image) {
    if (image === undefined) {
      this.bytes.set(ID_HEADER);
      return;
    }
    if (image.length !== TIMEKEEPER.size) {
      throw new RangeError(`Timekeeper image is ${image.length} bytes, the window is ${TIMEKEEPER.size}`);
    }
    this.bytes.set(image);
  }

  read8(offset) {
    return this.bytes[offset];
  }

  write8(offset, value) {
    this.bytes[offset] = value & 0xff;
  }
}
