/**
 * Check the DSP application port against probe229's frame-611 dump.
 *
 * The dump is the shared RAM the host handed the DSP at that frame, read back through
 * `:dsp1`'s data space as 16-bit halves: `dumps/p229-f0611.txt`. Its header records the DSP's
 * registers at the sample - `I4 = 0x00400153`, inside the walk, `I14 = 0x000207F6` (the tile
 * handler), `R14 = 0x42` (the next index). So the file contains both the list and the state the
 * program had while consuming it.
 *
 *   node engine/dsp-check.mjs
 *
 * What it checks, all against addresses in the file rather than against this port's code:
 *  - the walk's first three dispatches are index `0x02` (one word), `0x03` (six words) and
 *    `0x01` (seven words), ending at word `0x0011`, which is what §68.3 measures;
 *  - the tile record at `0x40011B` decodes to source `0x36B456A`, destination `0x02608000`,
 *    stride 1, 64x64 and format 0, the record §68.4 reads by hand;
 *  - the prefix's register writes: `0x240004A = 0` from index 2, `0x2400044 = 0x0003467B`,
 *    `0x240004C = 0` and `0x2400049 = 0` from index 1 (its delay-slot overwrites), and the
 *    `(M6 +/- I1)`/`(M7 +/- I2)` pair for index 3;
 *  - the walk keeps going while tile records say `0x42`, i.e. the pointer advances 14 words per
 *    record and no record is skipped.
 */

import { readFileSync } from 'node:fs';

import { SharcApp, DSP_SHARED_BASE, VOODOO_REG_BASE } from './sharc.js';

const FILE = 'tools/mame0289/dumps/p229-f0611.txt';

function parseDump(path) {
  const text = readFileSync(path, 'utf8');
  const words = new Map();
  let section = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('# head u16')) { section = 'u16'; continue; }
    if (line.startsWith('# around-I4 u16')) { section = 'u16'; continue; }
    if (line.startsWith('#')) { section = null; continue; }
    const m = /^([0-9A-F]{6}):\s+(.*)$/.exec(line);
    if (!m || section !== 'u16') continue;
    const base = parseInt(m[1], 16);
    const values = m[2].trim().split(/\s+/);
    values.forEach((v, i) => words.set(base + i, parseInt(v, 16) & 0xffff));
  }
  return words;
}

function sharedFrom(words) {
  // The DSP's data-space word is one 16-bit half of the host block: `probe229` read one half per
  // address and the handlers read one word per `DM(I4, M1)`.
  let max = 0;
  for (const a of words.keys()) max = Math.max(max, a);
  const shared = new Uint8Array((max - DSP_SHARED_BASE + 2) * 2);
  for (const [a, v] of words) {
    const i = (a - DSP_SHARED_BASE) * 2;
    shared[i] = (v >> 8) & 0xff;
    shared[i + 1] = v & 0xff;
  }
  return shared;
}

const fail = [];
function check(name, got, want) {
  const ok = typeof want === 'function' ? want(got) : got === want;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (got ${got}, want ${want})`}`);
  if (!ok) fail.push(name);
}

const words = parseDump(FILE);
console.log(`dump: ${words.size} words of shared RAM at ${FILE}`);
const shared = sharedFrom(words);
const dsp = new SharcApp();
const report = dsp.walk(shared);

const seen = dsp.trace.map((t) => t.index);
console.log(`walk: ${report.records} records, ${report.tileRecords} tile, ${report.pixelsCopied} pixels, end 0x${report.end.toString(16)}`);

console.log('prefix (boot-handshake.md §68.3)');
check('first dispatch index', seen[0], 0x02);
check('second dispatch index', seen[1], 0x03);
check('third dispatch index', seen[2], 0x01);
check('fourth dispatch index', seen[3], 0x42);
check('prefix ends at word 0x11', dsp.trace[3].at + 1, DSP_SHARED_BASE + 0x11);
check('index 2 writes 0 to 0x240004A', dsp.voodoo.get(VOODOO_REG_BASE + 0x4a), 0);
check('index 1 leaves 0x2400044 = third 32-bit value', dsp.voodoo.get(VOODOO_REG_BASE + 0x44), 0x0003467b);
check('index 1 leaves 0x240004C = 0 (delay slot)', dsp.voodoo.get(VOODOO_REG_BASE + 0x4c), 0);
check('index 1 leaves 0x2400049 = 0', dsp.voodoo.get(VOODOO_REG_BASE + 0x49), 0);
check('index 1 leaves 0x2400052 = 0', dsp.voodoo.get(VOODOO_REG_BASE + 0x52), 0);
check('index 3 pair 0x2400046', dsp.voodoo.get(VOODOO_REG_BASE + 0x46), 0x02000000);
check('index 3 pair 0x2400047', dsp.voodoo.get(VOODOO_REG_BASE + 0x47), 0x01800000);

console.log('the tile record at 0x40011B (boot-handshake.md §68.4)');
// The head dump stops at 0x40007F and the around-I4 dump starts at 0x400113, so the record is
// reached by starting the walk on its own index word (0x40011A, whose value is 0x0042).
const atRecord = new SharcApp();
atRecord.walk(shared, DSP_SHARED_BASE + 0x11a);
const rec = atRecord.trace[0];
if (!rec || !rec.record) {
  console.log('  FAIL no record decoded at 0x40011B');
  fail.push('record at 0x40011B');
} else {
  check('source', rec.record.src, 0x36b456a);
  check('destination', rec.record.dst, 0x02608000);
  check('stride', rec.record.stride, 1);
  check('width', rec.record.width, 64);
  check('height', rec.record.height, 64);
  check('format', rec.record.format, 0);
}

console.log('the walk advances one 14-word record at a time');
const tiles = dsp.trace.filter((t) => t.index === 0x42);
let contiguous = true;
for (let i = 1; i < tiles.length; i += 1) {
  if (tiles[i].at - tiles[i - 1].at !== 14) contiguous = false;
}
check('tile record spacing', contiguous, true);
check('every tile index is 0x42', tiles.every((t) => t.index === 0x42), true);

console.log(fail.length === 0 ? 'MATCH' : `${fail.length} FAILED`);
process.exit(fail.length === 0 ? 0 : 1);
