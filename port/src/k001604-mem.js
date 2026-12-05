/**
 * K001604 tile RAM (0x74020000-0x7403FFFF) and char RAM (0x74040000-0x7407FFFF) — port stub.
 *
 * Plain byte storage, not chip emulation. Everything the game does here is write-only:
 * `k001604-map.md` §6 counts **11 writes / 0 reads** in tile RAM and **16 writes / 0 reads**
 * in char RAM, and §9's live census saw the same accesses at boot with no readback. So this
 * holds the traffic faithfully and nothing depends on what it returns.
 *
 * The traffic it has to accept (`k001604-map.md` §6), which the port's own game code will
 * replay once those routines are ported:
 *
 *  - Char RAM is not one array: the halfword at 0x74000032 (the low half of the K037122's register
 *    0x30) selects one of eight banks and the boot clears four of them in turn (§18), so the model
 *    keeps eight 256 KB banks and addresses the selected one through the 0x74040000 window.
 *  - Tile RAM is cleared by `FUN_00034040(0x74020000, 0x6000)` and
 *    `FUN_00034040(0x74038000, 0x2000)`. Four 32-bit control words sit at 0x74038004,
 *    0x74038404, 0x74038804 and 0x74038C04 (stride 0x400) and get 0xFFFE, 0x3E, 0x7C0 and
 *    0x7FE; 0x74038008 gets 0. 0x74039000 is written four times through `stwu` by
 *    `FUN_00024560` / `FUN_0004e908`. Those are ordinary words inside this array — the stub
 *    stores them at their address and decodes nothing.
 *  - Char RAM is filled by font expansion: single bitplane bytes at 0x74040001, 0x74044001,
 *    0x74044003, 0x74048001 and up to 0x74048007 (`FUN_00050ce8`), plus a 16-byte-per-glyph
 *    path ending at 0x74043f01 and 0x74043f81 (`FUN_00050c1c`).
 *
 * Two layout notes the renderer will need, also from §6:
 *  - `char_w` consumes a 32-bit store's bits 8-15 and 24-31, i.e. byte lanes +1 and +3 of
 *    each word, which is why the game writes single bytes at those addresses. Storing bytes
 *    keeps that shape; a 32-bit access here is composed big-endian like the rest of the bus.
 *  - A tile entry is bits 0-12 tile, 17-21 colour, 22 flip X, 23 flip Y (16x16 BG uses 11
 *    tile bits). Nothing in the port interprets that yet.
 *
 * Neither region is ever enabled on screen: 0x60/0x6C are never written, so the FG/BG layers
 * stay off and the correct picture for this game is Voodoo-only (`k001604-map.md` §4).
 */

/** The contiguous 2D VRAM window, 128 KB tile followed by 256 KB char. */
export const K001604_RAM = Object.freeze({ base: 0x74020000, end: 0x7407ffff, size: 0x60000 });

/** Tile RAM: 0x74020000-0x7403FFFF, at offset 0 of the window. */
export const TILE_RAM = Object.freeze({ base: 0x74020000, end: 0x7403ffff, offset: 0x00000, size: 0x20000 });

/** Char RAM: 0x74040000-0x7407FFFF, at offset 0x20000 of the window. */
export const CHAR_RAM = Object.freeze({ base: 0x74040000, end: 0x7407ffff, offset: 0x20000, size: 0x40000 });

/** How many char RAM banks the select reaches: `m_reg[0x30] & 7`, eight of 256 KB = 2 MB. */
export const CHAR_BANKS = 8;

/**
 * The char-RAM bank select: the halfword at **0x74000032**, the low half of K037122 register 0x30.
 *
 * MAME's `k037122_device::char_r/char_w` do `m_char_ram[offset + (bank * (0x40000 / 4))]` with
 * `bank = m_reg[0x30] & 7`, against a 2 MB `m_char_ram`: eight banks of 256 KB, selected by the low
 * three bits of that register.
 *
 * Both writers of it compute the address the same way, and both were transcribed wrongly here at
 * first (as 0x74010032, a window MAME does not decode at all):
 *
 *   80050a58  lis   r6,0x7400 / addic r28,r6,-0x4070   ; r28 = 0x73FFBF90
 *   80050a6c  sth   r27,[r28+0x40A2]                  ; 0x74000032, bank 0 before the clears
 *   80002424  addic r27,r4,-0x4070 with lis r4,0x7400
 *   8000243c  sth   r31,[r27+0x40A2]                  ; the RAM-test filler, banks 3 down to 0
 *
 * The boot's 2D init cycles 0..3 through it (clearing four of the eight banks) and the RAM-test
 * filler cycles 3..0 (writing patterns into the same four). The other four banks are never
 * touched by the boot.
 */
export const CHAR_BANK_REG = Object.freeze({ address: 0x74000032, dword: 0x74000030, mask: 0x7 });

export class K001604Ram {
  /** 128 KB of tile RAM, shared by every board: the routine clears it once, outside its loop. */
  tile = new Uint8Array(TILE_RAM.size);

  /** Eight 256 KB char RAMs, one per bank the select reaches (2 MB in total). */
  char = Array.from({ length: CHAR_BANKS }, () => new Uint8Array(CHAR_RAM.size));

  /** Which char bank the 0x74040000 window currently addresses. */
  charBank = 0;

  /** A write to the select: keeps the bank inside the banks that exist. */
  selectCharBank(value) {
    this.charBank = value & (CHAR_BANKS - 1);
    return this.charBank;
  }

  /**
   * Tile RAM at offsets 0-0x1FFFF, the selected char bank at 0x20000-0x5FFFF.
   *
   * Nothing in the game reads either region back, so what these return never mattered to boot.
   * Wide accesses are the bus's business - it composes them big-endian from these bytes - and an
   * access past 0x7407FFFF fails in the router, which knows where the window ends.
   */
  read8(offset) {
    if (offset < TILE_RAM.size) return this.tile[offset];
    return this.char[this.charBank][offset - TILE_RAM.size];
  }

  write8(offset, value) {
    if (offset < TILE_RAM.size) {
      this.tile[offset] = value & 0xff;
      return;
    }
    this.char[this.charBank][offset - TILE_RAM.size] = value & 0xff;
  }
}

/**
 * The palette window: 16 384 entries x 32 bits, 64 KB at 0x74010000-0x7401FFFF.
 *
 * `k001604-map.md` §5: it is a real CLUT (`map(0x74010000, 0x7401ffff).ram().w(m_palette[0],
 * palette_device::write32)`), 16 384 entries of 32 bits with the top half unused, decoded by
 * `standard_rgb_decoder<5,5,5, 10,5,0>` into RGB555 (r<<10 | g<<5 | b), gfx banks 64 colours
 * each.
 *
 * Two corrections to what this comment used to say, both from §18's static pass and `probe52`:
 *
 *  - MAME does not decode this window at all. `hornet_map` maps `m_cg_view` over
 *    0x74000000-0x7407FFFF with handlers only for the register file, tile RAM and char RAM; the
 *    palette falls in the view's hole, so a write here reaches nothing and reads back 0.
 *  - The game *does* write it: `0x80050A28` (the boot's 2D init) stores four halfwords at
 *    0x74010030 (global+0x340 = 0xEA02), 0x74010032 (a CG-bank select, 0..3), 0x74010034 (= 3) and
 *    0x74010062 (= 1). Those are the only writes in the whole image; every other entry stays 0, so
 *    every tilemap pen resolves to black, which is consistent with 0x60/0x6C never being written.
 *
 * Storing them keeps the window a faithful slice of the map instead of a special case, and gives
 * the boot step somewhere real to write.
 */
export const PALETTE_RAM = Object.freeze({
  base: 0x74010000,
  end: 0x7401ffff,
  entries: 16384,
  size: 0x10000,
});

export class PaletteRam {
  /** 64 KB, zeroed: one byte per address, the whole 16 384-entry CLUT. */
  bytes = new Uint8Array(PALETTE_RAM.size);

  /** Every entry reads 0 except the four halfwords the 2D init writes (§18). */
  read8(offset) {
    return this.bytes[offset];
  }

  /**
   * Accepted and stored: `0x80050A28` writes four halfwords here at boot, and storing keeps the
   * window a faithful slice of the map instead of a special case.
   *
   * 16- and 32-bit accesses need no methods of their own: the bus composes them big-endian
   * from these bytes, exactly as it does for the other byte-wide ports, so there is one
   * storage form and one lane order to keep right.
   */
  write8(offset, value) {
    this.bytes[offset] = value & 0xff;
  }
}
