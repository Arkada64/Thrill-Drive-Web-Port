/**
 * Decode MAME's frame-420 tile RAM back into the K037122 console's character grid.
 *
 * `putc` (0x800545D8) maps a character to a tile code and writes two entries per cell:
 *
 *   entry = tileBase + (c & 0xF) + ((c << 1) & 0x1E0)   at 0x74028000 + col*0x400 + row*4
 *   entry + 0x10                                        at +0x400
 *
 * so the inverse is `c = (code & 0xF) | ((code >> 1) & 0xF0)` and the second store is the lower
 * half of a 16-pixel-tall cell. This prints the grid the boot wrote, which is what the port's
 * console has to reproduce.
 */
import { readFileSync } from 'node:fs';

const hex = (p) => {
  const t = readFileSync(p, 'utf8').replace(/\s+/g, '');
  const o = new Uint8Array(t.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(t.substr(i * 2, 2), 16);
  return o;
};

const tile = hex('tools/mame0289/dumps/f420_tile.hex');
const entry = (i) => {
  const at = 0x8000 + i * 4;
  return ((tile[at] << 24) | (tile[at + 1] << 16) | (tile[at + 2] << 8) | tile[at + 3]) >>> 0;
};
const decode = (code) => (code & 0xf) | ((code >> 1) & 0xf0);

const rows = [];
let nonZero = 0;
const kinds = new Map();
for (let i = 0; i < 16384; i++) {
  const e = entry(i);
  if (!e) continue;
  nonZero += 1;
  const tileCol = i & 255;
  const tileRow = i >> 8;
  const value = e & 0x1ff;
  const colour = (e >> 17) & 0x1f;
  kinds.set(colour, (kinds.get(colour) || 0) + 1);
  if (!rows[tileRow]) rows[tileRow] = [];
  const ch = decode(value);
  rows[tileRow][tileCol] = ch >= 0x20 && ch < 0x7f ? String.fromCharCode(ch) : '.';
}
console.log('non-zero entries:', nonZero, 'colour banks used:', [...kinds.entries()].map(([k, v]) => `${k}:${v}`).join(' '));
for (let r = 0; r < rows.length; r++) {
  if (!rows[r]) continue;
  let line = '';
  for (let c = 0; c < 64; c++) line += rows[r][c] ?? ' ';
  console.log(String(r).padStart(2) + '|' + line.replace(/\s+$/, '') + '|');
}

// The two ROM tables the console and the font expansion read.
const rom = readFileSync('tools/mame0289/dumps/ram.bin');
const clut = [];
for (let i = 0; i < 254; i++) clut.push(rom.readUInt16BE(0x180140 + i * 2));
console.log('CLUT source 0x80180140 first 12:', clut.slice(0, 12).map((v) => v.toString(16)).join(' '));
console.log('CLUT source last 4:', clut.slice(-4).map((v) => v.toString(16)).join(' '));
const nib = [];
for (let i = 0; i < 16; i++) nib.push(rom.readUInt16BE(0x17dd20 + i * 2));
console.log('nibble table 0x8017DD20:', nib.map((v) => v.toString(16).padStart(4, '0')).join(' '));
const planes = rom.subarray(0x17dd70, 0x17dd70 + 0x40);
console.log('font planes 0x8017DD70 first 64 bytes:', Buffer.from(planes).toString('hex'));
