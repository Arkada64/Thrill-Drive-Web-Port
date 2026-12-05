/**
 * K037122 — the board's 2D tile layer, the thing that actually draws the boot text screen.
 *
 * Transcribed from MAME's `src/mame/konami/k037122.cpp` (the register map, the tile and char
 * layouts, the CLUT decode and the `draw_roz` call), then checked against a real frame:
 * `tools/compare-frame.mjs` feeds this model the state `probe66` dumped from MAME at frame 420 and
 * compares the result with `tools/mame0289/snap/p63_f0402.png`, the captured boot text screen.
 *
 * Why this and not the K001604: `hornet_state::screen_update<Which>` (hornet.cpp 625-630) draws the
 * Voodoo's framebuffer and then composites this layer over it. The PowerPC never writes a Voodoo
 * register (0 `lis 0x7A00` sites in the image), so every pixel the game shows before the CG board
 * starts is this chip's output. `tools/ghidra/boot-handshake.md` §19-§20.
 *
 * What the chip is, from the MAME source comment:
 *
 *   - CLUT: 8192 entries of 16-bit BRG, 4 bytes each, "xxxxx-----------" blue (bits 16-20),
 *     "-----xxxxx------" red (11-15), "----------xxxxxx" green (0-5).
 *   - tilemap: either 256x64 or 128x128 tiles of 8x8, one 32-bit entry each, tile code in bits
 *     0-13, CLUT bank (256 colours) in bits 17-21, flip X in 22, flip Y in 23.
 *   - char RAM: 8 bpp 8x8, 128 bytes per tile, eight planes.
 *   - both the CLUT (8 KB) and the tilemap (64 KB) live *inside* tile RAM, at addresses selected
 *     by register 0x34 bit 2.
 *
 * Register file (32-bit dwords, 0x74000000-0x740000FF; the port's `K001604RegFile` holds them as
 * 16-bit halves because every access the game makes is `sth`/`lhz`):
 *
 *   0x20  scroll X / scroll Y start, 12.4 fixed point
 *   0x24  per-line increment: incXX / incXY, 4.12
 *   0x28  per-pixel increment: incYX / incYY, 4.12
 *   0x30  bit 16: 128x128 tilemap (clear = 256x64); bits 0-2: char RAM bank
 *   0x34  bit 2: CLUT at 0x18000 else 0x00000 (tilemap at 0x08000 else 0x00000);
 *         bit 16: tilemap Y origin, clear = "centre" and the draw subtracts 0x1000 from scroll Y
 */

import { CHAR_BANK_REG } from './k001604-mem.js';

/** The register window, as the map installs it: 0x74000000-0x740000FF. */
export const K037122 = Object.freeze({ base: 0x74000000, end: 0x740000ff });

/** The screen the board's `screen` device shows: `set_raw(16 MHz, 644, 41, 553, 428, 27, 411)`. */
export const SCREEN = Object.freeze({ width: 512, height: 384 });

/**
 * Where the visible area sits in the chip's raster: `set_raw(16 MHz, 644, 41, 553, 428, 27, 411)`.
 *
 * This is not decoration. `draw_roz_core` begins with
 *
 *     startx += blit.cliprect.left() * incxx + blit.cliprect.top() * incyx;
 *     starty += blit.cliprect.left() * incxy + blit.cliprect.top() * incyy;
 *
 * and for this layer the cliprect is the screen's visible area, so the draw starts from the scroll
 * register plus the 41,27 px the visible area is inset by. Measured, not assumed: at frame 420 the
 * scroll register holds -656,-432 in 12.4 = (-41,-27) px, which cancels the inset exactly and puts
 * the boot text at the top-left of the picture - which is where the captured frame has it. Without
 * this term the layer lands 41 px right and 27 px down, drawing the same 3688 pixels in the wrong
 * place.
 */
export const VISAREA = Object.freeze({ minX: 41, minY: 27 });

/**
 * The 2D config block `0x80002CE4` and the console's scroll refresh both read: `[[r2+0x0C]]`.
 *
 * `probe 74` reads r2 and that pointer over the boot: from frame 210 on, `[r2+0x0C]` is 0x80250354
 * and the two fields it matters for are
 *
 *   +0x20 = 0xFFFFFD70   -656 as int16, which is -(41 << 4)
 *   +0x24 = 0x00000E50    3664, which is 0x1000 - (27 << 4)
 *
 * 41 and 27 are `VISAREA`'s inset. The layer is scrolled 41 px left of its own origin and 4096-432
 * px down, and `draw_roz`'s cliprect pre-advance adds exactly those insets back - which is why the
 * boot text lands at the top-left of the picture. The block is a longer structure (its +0x0C, +0x10,
 * +0x14 ... hold other numbers), but only these two are read by the routines ported here.
 */
export const TWO_D_CONFIG = Object.freeze({
  address: 0x80250354,
  scrollAt: 0x20,
  scrollX: -656,
  scrollY: 3664,
  /**
   * The signed halfwords at +0x10..+0x1E, which `0x80002D50` turns into registers 0x00-0x0E. From
   * the same probe: +0x10 = 0x02000180, +0x14 = 0x02840028, +0x18 = 0x003001AC, +0x1C = 0x0006001A,
   * so these are the four dwords' two halves each. What the numbers mean is not established - they
   * arrive as a rectangle with two increments bolted on, and the routine's output is the only
   * thing the port needs to reproduce.
   */
  window: Object.freeze({
    0x10: 0x0200,
    0x12: 0x0180,
    0x14: 0x0284,
    0x16: 0x0028,
    0x18: 0x0030,
    0x1a: 0x01ac,
    0x1c: 0x0006,
    0x1e: 0x001a,
  }),
});

/** CLUT and tilemap offsets inside tile RAM, for each setting of register 0x34 bit 2. */
export const CLUT_AT_0 = 0x00000;
export const CLUT_AT_1 = 0x18000;
export const TILEMAP_AT_0 = 0x08000;
export const TILEMAP_AT_1 = 0x00000;

/** A glyph is 8 rows of 16 bytes: 8 pixels stored as little-endian 16-bit pens. */
const GLYPH_ROW_BYTES = 16;
const GLYPH_BYTES = 128;

/** `pal5bit` / `pal6bit` from MAME's `palette_device`: the usual bit replication. */
const pal5 = (v) => ((v & 0x1f) << 3) | ((v & 0x1f) >> 2);
const pal6 = (v) => ((v & 0x3f) << 2) | ((v & 0x3f) >> 4);

/**
 * `0x80002D50` - the block that programs registers 0x00-0x0E and 0x54, called from `0x800067AC`.
 *
 * `probe 75` traces 0x00-0x1F and every store to those offsets comes from here, at frame 213:
 * `+00`, `+04`, `+08`, `+0C` twice each (high and low half) and nothing else. The routine reads
 * eight *signed* halfwords out of the same 2D config and writes differences of them:
 *
 *   80002d58  lha   r3,0x18(r10)      r3  = cfg+0x18
 *   80002d5c  lha   r5,0x14(r10)      r5  = cfg+0x14
 *   80002d60  lha   r7,0x16(r10)      r7  = cfg+0x16
 *   80002d64  addic r12,r3,-1         r12 = cfg+0x18 - 1
 *   80002d68  subc  r3,r5,r3          r3  = cfg+0x14 - cfg+0x18
 *   80002d6c  addic r11,r5,-1         r11 = cfg+0x14 - 1
 *   80002d74  lha   r31,0x1A(r10)
 *   80002d78  lha   r5,0x10(r10)      r5  = cfg+0x10
 *   80002d7c  subc  r3,r3,r7          - cfg+0x16
 *   80002d80  subc  r3,r3,r5          - cfg+0x10
 *   80002d84  addic r6,r7,-1          r6  = cfg+0x16 - 1
 *   80002d8c  li    r7,0x446
 *   80002d90  sth   r7,0x40C4(r8)     0x74000054 = 0x0446
 *   80002d94  sth   r11,0x4070(r8)    0x74000000 = cfg+0x14 - 1
 *   80002d98  addic r3,r3,1
 *   80002d9c  sth   r6,0x4072(r8)     0x74000002 = cfg+0x16 - 1
 *   80002da0  sth   r3,0x4074(r8)     0x74000004 = the difference + 1
 *   80002da4  lha   r9,0x12(r10)
 *   80002dac  lha   r0,0x1E(r10)
 *   80002db0  sth   r12,0x4076(r8)    0x74000006 = cfg+0x18 - 1
 *   80002db4  lha   r3,0x1C(r10)
 *   80002db8  subc  r5,r31,r0         r5 = cfg+0x1A - cfg+0x1E
 *   80002dbc  sth   r4,0x4078(r8)     0x74000008 = cfg+0x1A - 1
 *   80002dc0  subc  r4,r5,r3          - cfg+0x1C
 *   80002dc4  addic r3,r3,-1
 *   80002dc8  subc  r4,r4,r9          - cfg+0x12
 *   80002dcc  sth   r3,0x407A(r8)     0x7400000A = cfg+0x1C - 1
 *   80002dd4  sth   r4,0x407C(r8)     0x7400000C = the difference
 *   80002dd8  sth   r0,0x407E(r8)     0x7400000E = cfg+0x1E - 1
 *
 * With the config `probe 74` read (cfg+0x10 = 0x0200, +0x12 = 0x0180, +0x14 = 0x0284,
 * +0x16 = 0x0028, +0x18 = 0x0030, +0x1A = 0x01AC, +0x1C = 0x0006, +0x1E = 0x001A) that is
 * 0x0283, 0x0027, 0x002D, 0x002F, 0x01AB, 0x0005, 0x000C, 0x0019 and 0x0446 at 0x54 - the dwords
 * `dumps/f420_regs.hex` and `f460_regs.hex` both hold.
 */
export function program2dWindow(bus, config = TWO_D_CONFIG) {
  const base = K037122.base;
  const half = (offset) => {
    const value = config.window[offset] & 0xffff;
    return value & 0x8000 ? value - 0x10000 : value; // lha, so signed
  };
  const cfg10 = half(0x10);
  const cfg12 = half(0x12);
  const cfg14 = half(0x14);
  const cfg16 = half(0x16);
  const cfg18 = half(0x18);
  const cfg1a = half(0x1a);
  const cfg1c = half(0x1c);
  const cfg1e = half(0x1e);
  const writes = [];
  const store = (offset, value) => {
    bus.write16(base + offset, value & 0xffff);
    writes.push({ offset, value: value & 0xffff });
  };
  store(0x54, 0x0446);
  store(0x00, cfg14 - 1);
  store(0x02, cfg16 - 1);
  store(0x04, cfg14 - cfg18 - cfg16 - cfg10 + 1);
  store(0x06, cfg18 - 1);
  store(0x08, cfg1a - 1);
  store(0x0a, cfg1c - 1);
  store(0x0c, cfg1a - cfg1e - cfg1c - cfg12);
  store(0x0e, cfg1e - 1);
  return {
    writes: writes.length,
    dwords: {
      0x00: bus.read16(base + 0x00) * 0x10000 + bus.read16(base + 0x02),
      0x04: bus.read16(base + 0x04) * 0x10000 + bus.read16(base + 0x06),
      0x08: bus.read16(base + 0x08) * 0x10000 + bus.read16(base + 0x0a),
      0x0c: bus.read16(base + 0x0c) * 0x10000 + bus.read16(base + 0x0e),
      0x54: bus.read16(base + 0x54) * 0x10000 + bus.read16(base + 0x56),
    },
  };
}

/**
 * `0x80002CE4` - the block that programs this chip's registers, called from `0x800067E0`.
 *
 * `probe 73` taps the register window and reports every store with its PC: 24 writes in the whole
 * boot, and this is the only site that writes more than the char-bank select. The disassembly is
 * twelve halfword stores off `r3 = 0x74000000 - 0x4070`:
 *
 *   80002cec  li    r0,0x10000 / addic r0,r0,-0x15D6   ; 0xEA2A
 *   80002cf8  sth   r0,0x40A0(r3)                      ; 0x74000030 = 0xEA2A
 *   80002d00  sth   r0,0x40A2(r3)                      ; 0x74000032 = 0     (char bank 0)
 *   80002d08  sth   r0,0x40A4(r3)                      ; 0x74000034 = 0
 *   80002d0c  sth   r5,0x40A6(r3)                      ; 0x74000036 = 0xC8
 *   80002d18  sth   r0,0x40C6(r3)                      ; 0x74000056 = 0
 *   80002d1c  sth   r0,0x409C(r3)                      ; 0x7400002C = 0
 *   80002d10  lwz   r5,0x20(r6)                        ; r6 = [r2+0x0C], the 2D config
 *   80002d14  lwz   r4,0x24(r6)
 *   80002d20  sth   r5,0x4090(r3)                      ; 0x74000020 = low16(cfg+0x20) = 0xFD70
 *   80002d24  sth   r4,0x4092(r3)                      ; 0x74000022 = low16(cfg+0x24) = 0x0E50
 *   80002d28  li    r6,0x1000
 *   80002d2c  sth   r0,0x4094(r3)                      ; 0x74000024 = 0
 *   80002d30  sth   r6,0x4096(r3)                      ; 0x74000026 = 0x1000
 *   80002d34  sth   r6,0x4098(r3)                      ; 0x74000028 = 0x1000
 *   80002d38  sth   r0,0x409A(r3)                      ; 0x7400002A = 0
 *
 * The dwords that leaves are 0x20 = 0xFD700E50, 0x24 = 0x00001000, 0x28 = 0x10000000,
 * 0x2C = 0, 0x30 = 0xEA2A0000, 0x34 = 0x000000C8 - exactly what `probe 66`/`probe 72` read back at
 * frames 420 and 460. Only 0x20/0x22 come from memory; everything else is a literal.
 */
export function program2dRegisters(bus, config = TWO_D_CONFIG) {
  const base = K037122.base;
  const writes = [];
  const store = (offset, value) => {
    bus.write16(base + offset, value & 0xffff);
    writes.push({ offset, value: value & 0xffff });
  };
  store(0x30, 0x10000 - 0x15d6); // 0x80002CF0: addic, so 0xEA2A
  store(0x32, 0); // char-RAM bank select, the low half of register 0x30
  store(0x34, 0);
  store(0x36, 0xc8);
  store(0x56, 0);
  store(0x2c, 0);
  store(0x20, config.scrollX & 0xffff);
  store(0x22, config.scrollY & 0xffff);
  store(0x24, 0);
  store(0x26, 0x1000);
  store(0x28, 0x1000);
  store(0x2a, 0);
  return {
    writes: writes.length,
    config: { address: config.address, scrollX: config.scrollX, scrollY: config.scrollY },
    // Read back through the register file, so this reports what the machine would see.
    dwords: {
      0x20: bus.read16(base + 0x20) * 0x10000 + bus.read16(base + 0x22),
      0x24: bus.read16(base + 0x24) * 0x10000 + bus.read16(base + 0x26),
      0x28: bus.read16(base + 0x28) * 0x10000 + bus.read16(base + 0x2a),
      0x2c: bus.read16(base + 0x2c) * 0x10000 + bus.read16(base + 0x2e),
      0x30: bus.read16(base + 0x30) * 0x10000 + bus.read16(base + 0x32),
      0x34: bus.read16(base + 0x34) * 0x10000 + bus.read16(base + 0x36),
    },
  };
}

/**
 * `0x8000481C` - the scroll refresh, which the console's message routine calls at `0x8005422C`.
 *
 *   8000481c  lwz   r3,0x0C(r2)         ; the 2D config
 *   80004824  lwz   r0,0x24(r3)
 *   80004828  lwz   r3,0x20(r3)
 *   80004830  sth   r3,0x4090(r4)       ; 0x74000020
 *   80004834  sth   r0,0x4092(r4)       ; 0x74000022
 *
 * Two halfwords: the same two fields the block above writes once, re-stored on every message. The
 * port runs it in the console step for that reason. With the config unchanged it writes the values
 * that are already there, which is what the machine does too.
 */
export function refresh2dScroll(bus, config = TWO_D_CONFIG) {
  bus.write16(K037122.base + 0x20, config.scrollX & 0xffff);
  bus.write16(K037122.base + 0x22, config.scrollY & 0xffff);
  return { writes: 2, scrollX: config.scrollX, scrollY: config.scrollY };
}

export class K037122Renderer {
  /**
   * @param vram  `K001604Ram`: `tile` (128 KB) holds CLUT + tilemap, `char[]` holds the banks.
   * @param regs  `K001604RegFile`: the 16-bit halves of this chip's 32-bit register file.
   */
  constructor(vram, regs) {
    this.vram = vram;
    this.regs = regs;
  }

  /** A 32-bit register: two 16-bit halves, big-endian, as the game's `sth` stores leave them. */
  read32(offset) {
    return ((this.regs.read16(offset) << 16) | this.regs.read16(offset + 2)) >>> 0;
  }

  write32(offset, value) {
    this.regs.write16(offset, (value >>> 16) & 0xffff);
    this.regs.write16(offset + 2, value & 0xffff);
    // The char bank is register 0x30's low three bits, i.e. the halfword at 0x32. This is the
    // write 0x80050A6C and the RAM-test filler both make (0x7400BF90 + 0x40A2 = 0x74000032).
    if (offset <= CHAR_BANK_REG.address && offset + 4 > CHAR_BANK_REG.address) {
      this.vram.selectCharBank(this.read32(0x30));
    }
  }

  /** Register 0x34 bit 2: where the CLUT and the tilemap start inside tile RAM. */
  get clutBase() {
    return this.read32(0x34) & 0x4 ? CLUT_AT_1 : CLUT_AT_0;
  }

  get tilemapBase() {
    return this.read32(0x34) & 0x4 ? TILEMAP_AT_1 : TILEMAP_AT_0;
  }

  /** 32 tiles wide and 64 rows (256x64) unless register 0x30 bit 16 asks for 128x128. */
  get tilemapSize() {
    return this.read32(0x30) & 0x10000 ? { cols: 128, rows: 128 } : { cols: 256, rows: 64 };
  }

  /** A tilemap entry: one big-endian dword out of tile RAM. */
  tileEntry(index) {
    const at = this.tilemapBase + index * 4;
    const t = this.vram.tile;
    return ((t[at] << 24) | (t[at + 1] << 16) | (t[at + 2] << 8) | t[at + 3]) >>> 0;
  }

  /** A CLUT entry: one big-endian dword, decoded to RGB the way MAME's set_pen_color call does. */
  clutEntry(index) {
    const at = this.clutBase + (index & 0x1fff) * 4;
    const t = this.vram.tile;
    const v = ((t[at] << 24) | (t[at + 1] << 16) | (t[at + 2] << 8) | t[at + 3]) >>> 0;
    return { r: pal5(v >> 6), g: pal6(v), b: pal5(v >> 11) };
  }

  /**
   * One glyph pixel: the pen for pixel (x, y) of a char tile, 0-255.
   *
   * Measured off MAME's own char RAM (`dumps/f420_char.hex`, glyph 0x87), not guessed: a glyph is
   * 128 bytes laid out as 8 rows of 16 bytes, and a row holds eight 16-bit words whose **high byte
   * is the pen** and whose low byte is unused (always 0). Glyph 0x87 row 1 reads
   * `00 00 00 06 00 03 00 01 00 03 00 06 00 00 00 00`, i.e. pens 0,6,3,1,3,6,0,0, and glyph 0x40 -
   * the tile the RAM test fills the whole map with - is all zero, which is why a map full of 0x40
   * draws nothing. Reading the word little-endian (low byte first) instead yields pens 0x0600,
   * 0x0300..., which land on empty CLUT banks and draw nothing either; the bit-plane layout first
   * assumed here decodes the glyphs as blank outright.
   */
  glyphPixel(tileCode, x, y) {
    const bank = this.vram.char[this.vram.charBank];
    const at = (tileCode & 0x3fff) * GLYPH_BYTES + y * GLYPH_ROW_BYTES + x * 2;
    return bank[at + 1];
  }

  /**
   * Draw the layer over an RGB buffer the size of the screen.
   *
   * MAME calls `tilemap->draw_roz(screen, bitmap, cliprect, scrollx<<12, scrolly<<12, incxx<<4,
   * incxy<<4, incyx[<<4], incyy<<4, ...)`: the scroll registers are 12.4 and the increments 4.12,
   * both promoted to the 16.16 fixed point `draw_roz` works in. Pen 0 is transparent, so whatever
   * is already in `out` (the Voodoo framebuffer, black here) shows through.
   *
   * One deliberate difference from MAME: the 128x128 path passes `incyx` *unshifted*, which looks
   * like a bug in the original and only matters for rotation this game never programs (all four
   * increments are 0 or 1.0). The port applies the same quirk so a rotated layer would still match.
   */
  draw(out = new Uint8Array(SCREEN.width * SCREEN.height * 3)) {
    const r20 = this.read32(0x20);
    const r24 = this.read32(0x24);
    const r28r = this.read32(0x28);
    const r30r = this.read32(0x30);
    const r34 = this.read32(0x34);

    const signed = (v) => (v << 16) >> 16; // int16_t, which is what MAME reads them as
    let scrollX = signed(r20 >> 16);
    let scrollY = signed(r20 & 0xffff);
    const incXX = signed(r28r >> 16);
    const incXY = signed(r28r & 0xffff);
    const incYX = signed(r24 >> 16);
    const incYY = signed(r24 & 0xffff);

    const wide = (r30r & 0x10000) !== 0;
    if ((r34 & 0x10000) === 0) scrollY -= wide ? 0x2000 : 0x1000;

    // Scroll (12.4 -> 16.16) plus the visible-area inset, as draw_roz_core's cliprect pre-advance.
    const startX = (scrollX << 12) + (VISAREA.minX << 16);
    const startY = (scrollY << 12) + (VISAREA.minY << 16);
    const ix = incXX << 4;
    const ixy = incXY << 4;
    const iyx = wide ? incYX : incYX << 4;
    const iyy = incYY << 4;

    const { cols, rows } = this.tilemapSize;
    const mapW = cols * 8;
    const mapH = rows * 8;
    const maskW = mapW - 1;
    const maskH = mapH - 1;

    let drawn = 0;
    for (let y = 0; y < SCREEN.height; y += 1) {
      const uRow = startX + y * iyx;
      const vRow = startY + y * iyy;
      for (let x = 0; x < SCREEN.width; x += 1) {
        const u = (uRow + x * ix) >> 16;
        const v = (vRow + x * ixy) >> 16;
        const tx = u & maskW;
        const ty = v & maskH;
        const entry = this.tileEntry((ty >> 3) * cols + (tx >> 3));
        const tile = entry & 0x3fff;
        const colour = (entry >> 17) & 0x1f;
        let px = tx & 7;
        let py = ty & 7;
        if (entry & (1 << 22)) px = 7 - px;
        if (entry & (1 << 23)) py = 7 - py;
        const pen = this.glyphPixel(tile, px, py);
        if (pen === 0) continue;
        const rgb = this.clutEntry((colour << 8) | pen);
        const at = (y * SCREEN.width + x) * 3;
        out[at] = rgb.r;
        out[at + 1] = rgb.g;
        out[at + 2] = rgb.b;
        drawn += 1;
      }
    }
    return { pixels: drawn, scrollX, scrollY, wide, cols, rows, clutBase: this.clutBase, tilemapBase: this.tilemapBase, charBank: this.vram.charBank };
  }
}
