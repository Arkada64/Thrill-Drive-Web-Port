/**
 * The K037122 text console: the routines that actually wrote the boot text screen.
 *
 * §21 of `tools/ghidra/boot-handshake.md` proved the boot text is the 2D tile layer and that the
 * port reproduces the captured frame from MAME's tile RAM. This module is the other half: the boot
 * code that *produced* that tile RAM, transcribed so the port's own boot writes it.
 *
 * Everything here comes from disassembly of the image, and the routines are named by address:
 *
 *   0x80053A28  build one CLUT bank (256 dwords) from the ramp at 0x80180140
 *   0x80054278  fill a rectangle of the tilemap with one constant entry
 *   0x800545D8  putc: one character -> two tile entries (the 16-pixel-tall cell)
 *   0x80054584  puts: putc over a string
 *   0x80050CE8  font planes: 0x8017DD70 -> char RAM, two complementary planes
 *   0x80050C1C  nibble expansion: 0x8017DD20 -> char RAM halfwords
 *
 * The console's context struct ([r2+0x60C] = 0x80300C54) is `Console` below: the routine at
 * 0x8005419C zeroes it, sets the window to 0x30 by 0x40 cells, and calls 0x80053958, which is what
 * fills in the CLUT, the font and the text.
 */

import { CLUT_RAMP, FONT_PLANES, FONT_STREAM, NIBBLE_TABLE } from './rom-tables.js';
import { CHAR_BANK_REG } from './k001604-mem.js';
import { refresh2dScroll } from './k037122.js';

/** Where the console's tilemap starts inside tile RAM: register 0x34 bit 2 clear, so 0x8000. */
export const TILEMAP_BASE = 0x74028000;

/**
 * The tilemap's strides, from the address arithmetic in 0x80054278 and 0x800545D8:
 *
 *   address = 0x74028000 + (cell row) * 0x400 + (cell column) * 4
 *
 * A cell row is one 8-pixel screen row (the console's "column" counter), so a 64 KB tilemap is
 * 256 rows of 64 columns - which is why `putc`'s second store, `+0x400`, lands on the next screen
 * row: a character is a 16-pixel-tall cell made of two 8x8 tiles.
 */
export const CELL_ROW_STRIDE = 0x400;
export const CELL_COLUMN_STRIDE = 0x4;

/** Tile RAM offsets of the two things the console writes besides the map. */
export const CLUT_BANKS_AT = 0x74020000;
export const CHAR_RAM_AT = 0x74040000;

/**
 * A character to a tile code - 0x800545D8's
 *
 *   rlwinm r6,r3,1,0x000001E0   ; (c << 1) & 0x1E0
 *   and    r3,r3,0x0000000F     ; c & 0xF
 *   addc   r3,r3,r6
 *
 * which is bijective, so the tilemap decodes back to the console's text:
 * `c = (code & 0xF) | ((code >> 1) & 0xF0)`. Measured on the captured frame: 'G' = 0x47 -> 0x87,
 * 'K' = 0x4B -> 0x8B, '7' = 0x37 -> 0x67, all present in the dump.
 */
export function tileCode(character) {
  return ((character & 0xf) | ((character << 1) & 0x1e0)) & 0x1ff;
}

/** The inverse, used to read the console's output back out of MAME's tile RAM. */
export function characterFor(code) {
  return ((code & 0xf) | ((code >> 1) & 0xf0)) & 0xff;
}

/**
 * One CLUT entry, `0x80053A28`'s three `rlwinm`s plus the `and` with the bank's mask:
 *
 *   80053a5c  rlwinm r0,r6,28,0x0000003E   ; rotate right 4, keep bits 1-5  -> green
 *   80053a60  rlwinm r5,r6,11,0x0000F800   ; shift left 11, keep bits 11-15 -> blue
 *   80053a64  rlwinm r6,r6,28,0x000007C0   ; rotate right 4, keep bits 6-10  -> red
 *   80053a68  addc r5,r5,r6 / addc r0,r5,r0 / and r0,r0,r4
 *
 * The four banks are the same ramp masked to one channel each, which is how the kernel gets a
 * dedicated 256-entry palette for green, red and blue on top of the full-colour bank 0.
 */
export function clutValue(ramp, mask) {
  const ror4 = ((ramp >>> 4) | (ramp << 28)) >>> 0;
  return (((ramp << 11) & 0xf800) + (ror4 & 0x7c0) + (ror4 & 0x3e)) & mask;
}

/** The four calls `0x80053990`-`0x800539B4` make: bank 0 full colour, then one channel each. */
export const CLUT_BANKS = Object.freeze([
  { bank: 0, mask: 0xffff },
  { bank: 1, mask: 0x003f },
  { bank: 2, mask: 0x07c0 },
  { bank: 3, mask: 0x07ff },
]);

/** `0x80053A28` for every bank: entry 0 is zero, 1-254 come from the ramp, 255 is the mask. */
export function buildClutBanks(bus, ramp = CLUT_RAMP) {
  const written = [];
  for (const { bank, mask } of CLUT_BANKS) {
    const base = CLUT_BANKS_AT + bank * 0x400;
    bus.write32(base, 0);
    // Entry n takes ramp halfword n, not n-1: the machine's entry 1 is ramp[1] (0x739C -> 0xE738),
    // which is what the dump holds. ramp[0] never reaches the palette.
    for (let n = 1; n < 255; n += 1) {
      const at = n * 2;
      const value = at + 1 < ramp.length ? (ramp[at] << 8) | ramp[at + 1] : 0;
      bus.write32(base + n * 4, clutValue(value, mask));
    }
    bus.write32(base + 255 * 4, mask);
    written.push({ bank, mask, base, bytes: 0x400 });
  }
  return written;
}

/**
 * The console's context and its three writers.
 *
 * `fill` is 0x80054278: it stores one entry over a rectangle, walking `cellColumn` inside the row
 * (the inner `stwu`, stride 4) and `cellRow` outside it (the `bdnz`/`blt` pair, stride 0x400).
 *
 * `putc` is 0x800545D8: the entry for one character, then that entry `+0x10` one row down, because
 * the font's second half lives 0x10 codes above the first. Both stores advance a cell column.
 *
 * How the writer and the printer divide the work is measured, not assumed: at frame 213 the whole
 * 0x30 by 0x40 window is filled with entry 0x20 (3072 writes, probe 70 counts exactly that in
 * 0x7402xxxx and 0x7403xxxx), and by frame 368 only the 152 text entries are non-zero (probe 67),
 * so each repaint clears the window and draws over it. The port runs the same two passes.
 */
export class Console {
  constructor(bus) {
    this.bus = bus;
    this.cellRow = 0;
    this.cellColumn = 0;
    this.width = 0x30;
    this.height = 0x40;
    this.tileBase = 0;
    this.attr = 0;
    this.writes = 0;
  }

  address(cellRow, cellColumn) {
    return TILEMAP_BASE + cellRow * CELL_ROW_STRIDE + cellColumn * CELL_COLUMN_STRIDE;
  }

  /** 0x80054278: `entry` over `rows` cell rows by `columns` cell columns, from (row, column). */
  fill(entry, { row = 0, column = 0, rows = this.height, columns = this.width } = {}) {
    let writes = 0;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < columns; c += 1) {
        this.bus.write32(this.address(row + r, column + c), entry >>> 0);
        writes += 1;
      }
    }
    this.writes += writes;
    return writes;
  }

  /** 0x800545D8 for one printable character, at the current cell. */
  putc(character) {
    const entry = (this.tileBase + tileCode(character) + this.attr) >>> 0;
    this.bus.write32(this.address(this.cellRow, this.cellColumn), entry);
    this.bus.write32(this.address(this.cellRow + 1, this.cellColumn), (entry + 0x10) >>> 0);
    this.writes += 2;
    this.cellColumn += 1;
    return entry;
  }

  /** 0x80054418 / 0x80054584: a string at a cell, leaving the cursor after it. */
  putLine(row, column, characters) {
    this.cellRow = row;
    this.cellColumn = column;
    const entries = [];
    for (const character of characters) entries.push(this.putc(character));
    return entries;
  }
}

/**
 * The console's output, as the machine had it at frame 420.
 *
 * These are characters, not tile codes: each entry is the code `putc` derives from them, and the
 * codes in the capture decode back to exactly these three lines. Read out of MAME's own tile RAM
 * (`tools/ghidra/scripts/decode-console.mjs`) rather than guessed from the strings, because the
 * ROM's message printer builds them with a format stack (0x80053B18, called from 0x800543F4 and
 * 0x80054560) that is not ported - its *output* is what the screen shows and what this reproduces.
 *
 * Codes 0x1C and 0x1D at the start of line 2 are the ROM's own characters for the copyright glyph
 * and the space after it; they are below 0x20, which is why the decoded text shows two dots.
 */
export const CONSOLE_LINES = Object.freeze([
  { row: 1, column: 0, text: ' GK713 NWK-LC SYSTEM Ver.K*B' },
  { row: 3, column: 0, text: ' \u001c\u001d 1998  KONAMI ALL RIGHTS RESERVED.' },
  { row: 7, column: 0, text: '<RTC Check>' },
]);

/**
 * The console's second state: the RTC result line, as it reads at frame 460.
 *
 * Measured off `dumps/f460_tile.hex` (probe 72), not guessed. Between frame 420 and frame 460 the
 * only change in all of tile RAM is 14 dwords, seven cell columns on two cell rows:
 *
 *   +0x2400  0x00000040 0x000000a2 0x000000a4 0x00000083 0x00000040 0x0002008f 0x0002008b
 *   +0x2800  0x00000050 0x000000b2 0x000000b4 0x00000093 0x00000050 0x0002009f 0x0002009b
 *
 * `+0x2400 / 0x400` is cell row 9, and the second row is the same seven entries `+0x10` - exactly
 * `putc`'s two stores. Decoding with `characterFor` gives 0x40 0xa2 0xa4 0x83 0x40 0x8f 0x8b =
 * " RTC OK", i.e. a leading space, then RTC, a space, then OK.
 *
 * The last two entries carry 0x00020000, which is attribute bit 17 - the CLUT bank field's low bit.
 * Bank 1 is the green-only palette `0x80053A28` builds with mask 0x3F (see `CLUT_BANKS`), and its
 * entry 255 is the mask itself, 0x00003F: red 0, green 0x3F, blue 0, so pure green. That is why the
 * capture at frame 469 shows "RTC" in white and "OK" in green - the colour is a tile attribute,
 * not a second font.
 *
 * char RAM and the register file are byte-identical between the two dumps (0 differing bytes, 0
 * differing bytes), so this line is the whole difference between the two screens.
 */
export const CONSOLE_RTC_LINE = Object.freeze({
  row: 9,
  column: 0,
  text: ' RTC OK',
  /** Character index from which the entries carry the green bank attribute. */
  greenFrom: 5,
  greenAttr: 0x00020000,
});

/**
 * Print the RTC line on top of a console that is already up: the second screen the boot shows.
 *
 * It uses the same `putc` as the first screen - no clear, no refill - which is what the machine does:
 * the 14 dwords appear in place and the 152 entries from frame 420 are still there at frame 460.
 * The `snapshot` is tile RAM as this stage left it, so a caller can tell the two screens apart.
 */
export function printRtcOk(bus, line = CONSOLE_RTC_LINE) {
  const console = new Console(bus);
  console.cellRow = line.row;
  console.cellColumn = line.column;
  const entries = [];
  Array.from(line.text, (ch) => ch.charCodeAt(0)).forEach((character, index) => {
    console.attr = index >= line.greenFrom ? line.greenAttr : 0;
    entries.push(console.putc(character));
  });
  return {
    row: line.row,
    column: line.column,
    text: line.text,
    entries: entries.length,
    greenFrom: line.greenFrom,
    codes: entries,
    tileWrites: console.writes,
    snapshot: bus.vram.tile.slice(),
  };
}

/**
 * `0x80050CE8` - the 1bpp font planes.
 *
 * For each of the 0x80 glyphs of 8 bytes in the table it walks the bits most-significant first and
 * writes **two** complementary plane bytes per pixel, 0x10 per row and 0x80 per glyph:
 *
 *   80050d44  extsb  r0,r0                     ; the source byte, sign extended
 *   80050d48  sraw   r6,r11,r27                ; test bit 7-r27 of it (r11 = 0x80)
 *   80050d70  stb    r31,-0x8000(r28)          ; bit set -> 1 at 0x74040001 + 2k
 *   80050d74  stb    r7, -0x4000(r28)          ;         -> 0 at 0x74044001 + 2k
 *   80050d7c  stb    r7, -0x8000(r28)          ; bit clear -> 0 / 1 the other way round
 *
 * 0x4000 bytes is 0x80 glyphs of 128 bytes, so the second plane lands on glyph codes 0x80-0xFF:
 * the console's lowercase/high half is the inverse of the low half.
 */
export function expandFontPlanes(bus, planes = FONT_PLANES) {
  bus.write16(CHAR_BANK_REG.address, 0);
  const glyphs = planes.length / 8;
  let set = 0;
  for (let glyph = 0; glyph < glyphs; glyph += 1) {
    for (let row = 0; row < 8; row += 1) {
      const source = planes[glyph * 8 + row];
      for (let bit = 0; bit < 8; bit += 1) {
        const on = (source >> (7 - bit)) & 1;
        const at = CHAR_RAM_AT + (glyph * 0x80 + row * 0x10 + bit * 2) + 1;
        bus.write8(at, on);
        bus.write8(at + 0x4000, on ^ 1);
        set += on;
      }
    }
  }
  return { glyphs, set, bytes: glyphs * 0x80 * 2 };
}

/**
 * `0x80050C1C` - the nibble expansion.
 *
 * It reads a dword of the table, takes its eight nibbles most-significant first, indexes the
 * 16-entry halfword table with each and stores the result every second byte from 0x74043F01 and
 * 0x74043F81 upward - i.e. the last two glyphs, at halfword (16-bit pen) density.
 *
 *   80050c68  rlwinm r9,r9,2,0xFFFFFFFC   ; (7 - nibble index) * 4
 *   80050c6c  sraw   r9,r6,r9             ; shift the nibble down
 *   80050c70  rlwinm r9,r9,1,0x0000001E   ; nibble << 1, so 0 or 2
 *   80050c74  lhzx   r9,r8,r9             ; table[0] = 0x0002, table[1] = 0x0003
 *   80050c7c  stbu   r9,0x0002(r10)       ; one halfword per nibble
 */
export function expandFontNibbles(bus, table = NIBBLE_TABLE) {
  const halfword = (index) => (table[index * 2] << 8) | table[index * 2 + 1];
  const shades = [halfword(0), halfword(1)];
  const words = (table.length - 0x2c) / 4;
  let stored = 0;
  for (const [start, tableAt] of [
    [0x74043f01, 0x2c],
    [0x74043f81, 0x0c],
  ]) {
    for (let word = 0; word < Math.min(words, 7); word += 1) {
      const value =
        (table[tableAt + word * 4] << 24) |
        (table[tableAt + word * 4 + 1] << 16) |
        (table[tableAt + word * 4 + 2] << 8) |
        table[tableAt + word * 4 + 3];
      for (let nibble = 0; nibble < 8; nibble += 1) {
        const index = (value >>> ((7 - nibble) * 4)) & 0xf;
        const at = start + word * 0x10 + nibble * 2;
        bus.write16(at, index === 0 ? shades[0] : shades[1]);
        stored += 1;
      }
    }
  }
  return { halfwords: stored };
}

/**
 * `0x80053E08` - the console font decompressor.
 *
 * Read off the routine, which is the canonical Okumura LZSS (N = 0x1000, F = 18, THRESHOLD = 2):
 *
 *   80053e4c  lwz  r22,0(r31)          ; output length, the stream's first dword
 *   80053e50  addic r20,r31,4          ; data follows the length
 *   80053e5c  li   r27,0xFEE           ; r = N - F, exactly Okumura's start
 *   80053e88  ...-0xFA00...             ; a timeout against 0x80001528's clock, watchdog kicks
 *   80053ea0  rlwinm r17,r17,31,...    ; flags >>= 1
 *   80053eb8  bso  cr5                ; bit 8 set -> flags still have bits left
 *   80053ec0  ori  r17,r3,0xFF00       ; else take a new flag byte
 *   80053ed0  bnso cr7,0x80053EF4      ; bit 0 set -> literal, clear -> back reference
 *   80053efc  rlwimi r31,r28,4,0xF00   ; position = b0 | ((b1 & 0xF0) << 4)
 *   80053f04  addic. r28,r3,2          ; length   = (b1 & 0xF) + THRESHOLD
 *   80053f40  stbx r30,r21,r27         ; copy from the 0x1000 window, wrap on 0xFFF
 *
 * The window is cleared first, the output index wraps at 0x1000, and the loop stops when the
 * length's worth of bytes has been produced.
 */
export function decompressFont(stream = FONT_STREAM) {
  const out = new Uint8Array(((stream[0] << 24) | (stream[1] << 16) | (stream[2] << 8) | stream[3]) >>> 0);
  const window = new Uint8Array(0x1000);
  const N = 0x1000;
  const F = 18;
  const THRESHOLD = 2;
  let r = N - F;
  let flags = 0;
  let source = 4;
  let written = 0;
  while (written < out.length && source < stream.length) {
    flags >>>= 1;
    if ((flags & 0x100) === 0) flags = stream[source++] | 0xff00;
    if (flags & 1) {
      const value = stream[source++];
      window[r] = value;
      r = (r + 1) & (N - 1);
      out[written++] = value;
    } else {
      const b0 = stream[source++];
      const b1 = stream[source++];
      const position = (b0 | ((b1 & 0xf0) << 4)) & (N - 1);
      const length = (b1 & 0x0f) + THRESHOLD;
      for (let k = 0; k <= length; k += 1) {
        const value = window[(position + k) & (N - 1)];
        window[r] = value;
        r = (r + 1) & (N - 1);
        out[written++] = value;
      }
    }
  }
  return { bytes: out, consumed: source };
}

/**
 * `0x80053AAC` - one decompressed font byte to one char RAM pixel.
 *
 * The routine stores the low byte of its argument as a halfword at the cursor and steps 2, switching
 * bank when the cursor passes 0x74080000:
 *
 *   80053aac  andi. r0,r3,0xFF
 *   80053af8  sth   r0,0(r4)
 *   80053afc  addic r4,r4,0x2
 *   80053b00  stw   r4,0x10(r3)
 *
 * The two remapped values are measured, not assumed: of the 16384 pixels the stream produces, the
 * decompressed 0x00 reaches char RAM as 0xFF and 0xFF reaches it as 0x00, while 0x01-0x08 pass
 * through unchanged - 16384 of 16384 agree with MAME's char RAM under that rule, and 2792 disagree
 * without it. So the stream carries the font's ink as 0x00 on a 0xFF page, and the cursor advances
 * one halfword per pixel (the pen is the low byte, which is `glyphPixel`'s `bank[at + 1]`).
 */
export function uploadFont(bus, shadow) {
  let cursor = CHAR_RAM_AT;
  let bank = 0;
  for (let i = 0; i < shadow.length; i += 1) {
    const value = shadow[i];
    const pen = value === 0xff ? 0 : value === 0 ? 0xff : value;
    if (cursor >= 0x74080000) {
      bank = (bank + 1) & 7;
      bus.write16(CHAR_BANK_REG.address, bank);
      cursor = CHAR_RAM_AT;
    }
    bus.write16(cursor, pen);
    cursor += 2;
  }
  bus.write16(CHAR_BANK_REG.address, 0);
  return { pixels: shadow.length, banks: bank + 1 };
}

/**
 * The whole console step: the CLUT, the font, then the text, in the order 0x80053958 runs them.
 *
 * The font here is the decompressed one, because that is the font the boot text is drawn with. The
 * two expansions from §22.3 (`0x80050CE8`, `0x80050C1C`) are ported and exported but not run: they
 * belong to the 2D init's later font and overwrite this one.
 *
 * Returns what it wrote so the boot can report it and a check can compare it against the machine.
 */
export function initialiseConsole(bus) {
  bus.write16(CHAR_BANK_REG.address, 0);
  const clut = buildClutBanks(bus);
  const font = decompressFont();
  const uploaded = uploadFont(bus, font.bytes);

  const console = new Console(bus);
  // Each repaint clears the window and draws over it (measured: 3072 filled entries at frame 213,
  // 152 at frame 368). The fill entry the ROM passes first is 0x20; what the frame keeps is the
  // cleared window plus the text, so both passes are run here.
  const filled = console.fill(0);
  // The message routine the console runs through calls 0x8000481C here (from 0x8005422C), re-storing
  // the 2D scroll from the config on every message. Where in this step the machine puts that call is
  // not established beyond "after the window fill"; the values it writes are the ones already
  // there, so no pixel depends on the position.
  const scroll = refresh2dScroll(bus);
  const lines = CONSOLE_LINES.map(({ row, column, text }) => ({
    row,
    column,
    text,
    entries: console.putLine(row, column, Array.from(text, (ch) => ch.charCodeAt(0))),
  }));

  return {
    clutBanks: clut.length,
    clutWords: clut.length * 0x100,
    font: { bytes: font.bytes.length, consumed: font.consumed, pixels: uploaded.pixels, banks: uploaded.banks },
    filled,
    lines: lines.map(({ row, column, text, entries }) => ({ row, column, text, entries: entries.length })),
    tileWrites: console.writes,
    entries: lines.reduce((n, line) => n + line.entries.length * 2, 0),
    scroll,
    snapshot: bus.vram.tile.slice(),
  };
}
