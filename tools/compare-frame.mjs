/**
 * Render the port's 2D layer from a MAME memory dump and compare it with a captured frame.
 *
 * This is the check that `port/src/k037122.js` matches the chip: `probe66` dumps the state MAME has
 * at frame 420 (registers, tile RAM, the selected char bank), the port's renderer draws it, and the
 * result is compared pixel for pixel against `snap/p63_f0402.png`, the frame MAME's own output had
 * at that moment. Agreement means the register decode, the CLUT, the tilemap, the glyph layout and
 * the scroll maths are all right.
 *
 *   node tools/compare-frame.mjs
 *
 * PNG in and out are done here rather than with a dependency: the port ships none, and a PNG reader
 * for colour type 2 is forty lines.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync, deflateSync } from 'node:zlib';

import { K001604Ram } from '../port/src/k001604-mem.js';
import { K001604RegFile } from '../port/src/k001604.js';
import { K037122Renderer, SCREEN } from '../port/src/k037122.js';

const DUMP = 'tools/mame0289/dumps';
const FRAME = 'tools/mame0289/snap/p63_f0402.png';
const OUT = 'tools/mame0289/snap/port_f420.png';

// ---------------------------------------------------------------- PNG

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colour = 0;
  let interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      colour = body[9];
      interlace = body[12];
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + length;
  }
  if (depth !== 8 || colour !== 2 || interlace !== 0) {
    throw new Error(`unsupported PNG: depth=${depth} colour=${colour} interlace=${interlace}`);
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 3;
  const stride = width * bpp;
  const out = Buffer.alloc(width * height * bpp);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let i = 0; i < stride; i += 1) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      const x = line[i];
      let v;
      switch (filter) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new Error(`bad PNG filter ${filter}`);
      }
      cur[i] = v & 0xff;
    }
    cur.copy(out, y * stride);
    prev = cur;
  }
  return { width, height, data: out };
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function encodePng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------- dumps

const hex = (path) => {
  const text = readFileSync(path, 'utf8').replace(/\s+/g, '');
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(text.substr(i * 2, 2), 16);
  return out;
};

const vram = new K001604Ram();
const regs = new K001604RegFile();
const dumpRegs = hex(`${DUMP}/f420_regs.hex`);
for (let offset = 0; offset < dumpRegs.length - 1; offset += 2) {
  regs.write16(offset, (dumpRegs[offset] << 8) | dumpRegs[offset + 1]);
}
vram.tile.set(hex(`${DUMP}/f420_tile.hex`));

const layer = new K037122Renderer(vram, regs);
const bank = regs.read16(0x32) & 0x7;
vram.selectCharBank(bank);
vram.char[bank].set(hex(`${DUMP}/f420_char.hex`));

const out = new Uint8Array(SCREEN.width * SCREEN.height * 3);
const info = layer.draw(out);

console.log('registers:');
for (const off of [0x20, 0x24, 0x28, 0x30, 0x34]) {
  console.log(`  0x${off.toString(16)} = 0x${layer.read32(off).toString(16).padStart(8, '0')}`);
}
console.log(`char bank ${bank}, CLUT at 0x${info.clutBase.toString(16)}, tilemap at 0x${info.tilemapBase.toString(16)}`);
console.log(`map ${info.cols}x${info.rows} tiles, scroll (${info.scrollX}, ${info.scrollY}) in 12.4 = (${info.scrollX / 16}, ${info.scrollY / 16}) px`);
console.log(`drew ${info.pixels} opaque pixels of ${SCREEN.width * SCREEN.height}`);

// ---------------------------------------------------------------- compare

const reference = decodePng(readFileSync(FRAME));
if (reference.width !== SCREEN.width || reference.height !== SCREEN.height) {
  throw new Error(`reference is ${reference.width}x${reference.height}`);
}
let differing = 0;
let maxDelta = 0;
let refPixels = 0;
let portPixels = 0;
const samples = [];
for (let i = 0; i < SCREEN.width * SCREEN.height; i += 1) {
  const a = i * 3;
  const r = reference.data[a];
  const g = reference.data[a + 1];
  const b = reference.data[a + 2];
  if (r || g || b) refPixels += 1;
  if (out[a] || out[a + 1] || out[a + 2]) portPixels += 1;
  const d = Math.max(Math.abs(r - out[a]), Math.abs(g - out[a + 1]), Math.abs(b - out[a + 2]));
  if (d !== 0) {
    differing += 1;
    if (d > maxDelta) maxDelta = d;
    if (samples.length < 8) {
      samples.push(
        `(${i % SCREEN.width},${Math.floor(i / SCREEN.width)}) ref=${r},${g},${b} port=${out[a]},${out[a + 1]},${out[a + 2]}`,
      );
    }
  }
}
console.log(`reference lit pixels: ${refPixels}, port lit pixels: ${portPixels}`);
console.log(`differing pixels: ${differing}, max channel delta: ${maxDelta}`);
for (const s of samples) console.log(`  ${s}`);

writeFileSync(OUT, encodePng(SCREEN.width, SCREEN.height, Buffer.from(out)));
console.log(`wrote ${OUT}`);
process.exit(differing === 0 ? 0 : 1);
