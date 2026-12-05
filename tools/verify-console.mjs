/**
 * Does the port's own boot produce the two console screens?
 *
 * Runs `bootSequence` only - the boot puts both screens up itself (`BOOT_SCREEN`, reported as
 * `boot.screen`, then `CONSOLE_RTC_LINE`, reported as `boot.rtcScreen`) - and compares what each
 * stage left behind with what MAME had at the matching frame:
 *
 *   state 1, frame 420:  CLUT + 152 tilemap entries vs `dumps/f420_tile.hex`,
 *                        char RAM vs `dumps/f420_char.hex`,
 *                        the rendered frame vs `snap/p63_f0402.png`
 *   state 2, frame 460:  the same CLUT and char RAM, 166 tilemap entries vs `dumps/f460_tile.hex`,
 *                        the rendered frame vs `snap/p63_f0469.png`
 *
 * Each stage reports the tile RAM it left (`snapshot`), so the first screen can be rendered even
 * though the boot has already drawn the second one over it.
 *
 *   node tools/verify-console.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

import { createBusStub } from '../port/src/sysreg.js';
import { applyDefaultSettings, bootSequence, createSettingsState } from '../port/src/boot.js';
import { K037122Renderer, SCREEN } from '../port/src/k037122.js';
import { CHAR_RAM } from '../port/src/k001604-mem.js';
import { fillScreenRecord } from '../port/src/screen-record.js';
import { GlobalBlock } from '../port/src/global-block.js';
import { clearFrameState } from '../port/src/frame-state.js';
import { Timekeeper, TIMEKEEPER } from '../port/src/timekeeper.js';
import { installGameId, readGameId, verifyGameId } from '../port/src/game-id.js';
import { restore2d } from '../port/src/two-d-snapshot.js';

const DUMP = 'tools/mame0289/dumps';
const SCREEN1_FRAME = 'tools/mame0289/snap/p63_f0402.png';
const SCREEN2_FRAME = 'tools/mame0289/snap/p63_f0469.png';

const hex = (path) => {
  const text = readFileSync(path, 'utf8').replace(/\s+/g, '');
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(text.substr(i * 2, 2), 16);
  return out;
};

function decodePng(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  while (pos < buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 3;
  const data = Buffer.alloc(width * height * 3);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let i = 0; i < stride; i += 1) {
      const a = i >= 3 ? cur[i - 3] : 0;
      const b = prev[i];
      const c = i >= 3 ? prev[i - 3] : 0;
      const x = line[i];
      let v;
      if (filter === 0) v = x;
      else if (filter === 1) v = x + a;
      else if (filter === 2) v = x + b;
      else if (filter === 3) v = x + ((a + b) >> 1);
      else {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      cur[i] = v & 255;
    }
    cur.copy(data, y * stride);
    prev = cur;
  }
  return { width, height, data };
}

// The cabinet these checks belong to: the NVRAM image MAME wrote out, frozen as a fixture. MAME
// rewrites `tools/mame0289/nvram/thrilldgkk/m48t58` on every run, so that file is never read here -
// the reference is this copy, pinned by sha256 (`port/fixtures/README.md` has its provenance). Its
// record at 0x20 is the one probe 78's frames carry, and probe 79 read the same bytes out of it at
// frame 150 and 600. A factory image has zeros there, fails the gate at 0x800A7194 and never boots.
const CABINET_FIXTURE = 'port/fixtures/thrilldgkk-m48t58.bin';
const CABINET_SHA256 = '14a8fbdbe4b2fd2ea6b85a51e07fe8d3f0031c67fd1f823c4706d97acbf5e2fe';
const cabinet = new Uint8Array(readFileSync(CABINET_FIXTURE));
const cabinetHash = createHash('sha256').update(cabinet).digest('hex');
if (cabinetHash !== CABINET_SHA256) {
  console.error(`fixture ${CABINET_FIXTURE} is sha256 ${cabinetHash}, expected ${CABINET_SHA256}`);
  process.exit(1);
}
const bus = createBusStub({ nvram: cabinet });
// The CG control register is write-only (`sysreg.js` refuses to read the write half), so the value is
// captured at the bus instead of read back.
const cgWrites = [];
const busWrite8 = bus.write8.bind(bus);
bus.write8 = (addr, value) => {
  if ((addr >>> 0) === 0x7d010007) cgWrites.push(value & 0xff);
  return busWrite8(addr, value);
};
const settings = createSettingsState();
const boot = bootSequence(bus, { us: 0 }, settings);
if (!boot.screen) throw new Error('bootSequence did not put up a screen');
if (!boot.rtcScreen) throw new Error('bootSequence did not print the RTC line');

const describe = (name, step) =>
  console.log(
    `${name}: row ${step.row} col ${step.column} "${step.text}" (${step.entries} cells, ` +
      `${step.tileWrites} tile writes)`,
  );

console.log(
  `boot: ${boot.stage}, ${boot.steps.length} steps, ${boot.unported.length} unported, ` +
    `screen from 0x${boot.screenAt.at.toString(16)} -> 0x${boot.screenAt.target.toString(16)}`,
);
console.log(
  `first screen: ${boot.screen.clutBanks} CLUT banks (${boot.screen.clutWords} words), ` +
    `font ${boot.screen.font.bytes} bytes decoded from ${boot.screen.font.consumed} stream bytes, ` +
    `${boot.screen.font.pixels} pixels uploaded`,
);
console.log(`first screen: filled ${boot.screen.filled} entries, ${boot.screen.entries} text entries`);
for (const line of boot.screen.lines) {
  console.log(`  row ${line.row} col ${line.column}: "${line.text}" (${line.entries} cells)`);
}
describe('second screen', boot.rtcScreen);
console.log(
  `  entry codes: ${boot.rtcScreen.codes.map((c) => '0x' + c.toString(16)).join(' ')} ` +
    `(green from cell ${boot.rtcScreen.greenFrom})`,
);

// ------------------------------------------------------------------ the two states

const machineTile1 = hex(`${DUMP}/f420_tile.hex`);
const machineTile2 = hex(`${DUMP}/f460_tile.hex`);
const machineChar1 = hex(`${DUMP}/f420_char.hex`);
const machineChar2 = hex(`${DUMP}/f460_char.hex`);

// The register file, the tile RAM and the char banks all come from `boot.snapshot`: the boot records
// them together at the console's frame (what frames 420 and 460 capture), because the init calls after
// it - 0x8000225C's clears and 0x80002288's view - are later than those frames. This check reads
// that one moment; the boot's own end state is checked separately below.
const snap = restore2d(boot.snapshot);
const portRegs = snap.regs;
const portVram = snap.vram;
const layer = new K037122Renderer(portVram, portRegs);

// The whole of 0x00-0x3F (32 halfwords), against what MAME had at frame 420. The two register
// dumps agree with each other too: f420_regs.hex and f460_regs.hex differ in 0 bytes.
const machineRegs = hex(`${DUMP}/f420_regs.hex`);
let regDiff = 0;
const regSamples = [];
for (let offset = 0; offset < 0x40; offset += 2) {
  const ported = portRegs.read16(offset);
  const expected = ((machineRegs[offset] << 8) | machineRegs[offset + 1]) & 0xffff;
  if (ported !== expected) {
    regDiff += 1;
    if (regSamples.length < 6) {
      regSamples.push(`+${offset.toString(16)} port=${ported.toString(16).padStart(4, '0')} machine=${expected.toString(16).padStart(4, '0')}`);
    }
  }
}
const regWords = (from) =>
  [0x00, 0x04, 0x08, 0x0c, 0x14, 0x20, 0x24, 0x28, 0x2c, 0x30, 0x34]
    .filter((offset) => offset >= from)
    .map((offset) =>
      `0x${offset.toString(16).padStart(2, '0')}=` +
      (portRegs.read16(offset) * 0x10000 + portRegs.read16(offset + 2))
        .toString(16)
        .padStart(8, '0'),
    );
console.log(
  `K037122 registers 0x00-0x3F (32 halfwords): ${regDiff} differ from frame 420` +
    `${regSamples.length ? ' -> ' + regSamples.join(', ') : ''}`,
);
console.log(`  0x00-0x14: ${regWords(0x00).slice(0, 5).join(' ')}`);
console.log(`  0x20-0x34: ${regWords(0x20).join(' ')} (scroll from 0x${boot.registers.config.address.toString(16)})`);

const portChar = portVram.char[0];

const charDiffs = [machineChar1, machineChar2].map((machineChar) => {
  let differing = 0;
  const samples = [];
  for (let i = 0; i < CHAR_RAM.size; i += 1) {
    if (portChar[i] !== machineChar[i]) {
      differing += 1;
      if (samples.length < 5) {
        samples.push(`+${i.toString(16)} port=${portChar[i].toString(16)} machine=${machineChar[i].toString(16)}`);
      }
    }
  }
  return { differing, samples };
});
console.log(
  `char RAM (bank 0): ${charDiffs[0].differing} of ${CHAR_RAM.size} bytes differ vs frame 420, ` +
    `${charDiffs[1].differing} vs frame 460` +
    (charDiffs[0].samples.length ? ' -> ' + charDiffs[0].samples.join(', ') : ''),
);

const compareDwords = (label, tile, machine, from, to) => {
  let differing = 0;
  const samples = [];
  for (let offset = from; offset < to; offset += 4) {
    const ported =
      ((tile[offset] << 24) | (tile[offset + 1] << 16) | (tile[offset + 2] << 8) | tile[offset + 3]) >>> 0;
    const expected =
      ((machine[offset] << 24) | (machine[offset + 1] << 16) | (machine[offset + 2] << 8) | machine[offset + 3]) >>> 0;
    if (ported !== expected) {
      differing += 1;
      if (samples.length < 5) {
        samples.push(
          `+${offset.toString(16)} port=${ported.toString(16).padStart(8, '0')} ` +
            `machine=${expected.toString(16).padStart(8, '0')}`,
        );
      }
    }
  }
  console.log(`${label}: ${differing} of ${(to - from) / 4} dwords differ${samples.length ? ' -> ' + samples.join(', ') : ''}`);
  return differing;
};

const out = new Uint8Array(SCREEN.width * SCREEN.height * 3);

function checkState(name, snapshot, machineTile, framePath) {
  portVram.tile.set(snapshot);
  const clutDiff = compareDwords(`${name} CLUT (0x0000-0x0FFF)`, snapshot, machineTile, 0x0000, 0x1000);
  const mapDiff = compareDwords(`${name} tilemap (0x8000-0x17FFF)`, snapshot, machineTile, 0x8000, 0x18000);

  const drawn = layer.draw(out);
  const reference = decodePng(readFileSync(framePath));
  let differing = 0;
  let refPixels = 0;
  let portPixels = 0;
  let maxDelta = 0;
  const samples = [];
  for (let i = 0; i < SCREEN.width * SCREEN.height; i += 1) {
    const at = i * 3;
    const r = reference.data[at];
    const g = reference.data[at + 1];
    const b = reference.data[at + 2];
    if (r || g || b) refPixels += 1;
    if (out[at] || out[at + 1] || out[at + 2]) portPixels += 1;
    const delta = Math.max(Math.abs(r - out[at]), Math.abs(g - out[at + 1]), Math.abs(b - out[at + 2]));
    if (delta !== 0) {
      differing += 1;
      maxDelta = Math.max(maxDelta, delta);
      if (samples.length < 6) {
        samples.push(
          `(${i % SCREEN.width},${Math.floor(i / SCREEN.width)}) ref=${r},${g},${b} ` +
            `port=${out[at]},${out[at + 1]},${out[at + 2]}`,
        );
      }
    }
  }
  console.log(
    `${name} render: ${drawn.pixels} pixels drawn, ${portPixels} lit (capture has ${refPixels}); ` +
      `${differing} pixels differ, max channel delta ${maxDelta}`,
  );
  for (const sample of samples) console.log(`  ${sample}`);
  return { clutDiff, mapDiff, differing, drawn, refPixels };
}

const first = checkState('frame 420:', boot.screen.snapshot, machineTile1, SCREEN1_FRAME);
const second = checkState('frame 460:', boot.rtcScreen.snapshot, machineTile2, SCREEN2_FRAME);

// The RTC line is the whole difference between the screens: check that the boot's second snapshot
// differs from its first in exactly the 14 dwords probe 72 measured, and nowhere else.
const word = (tile, i) => ((tile[i] << 24) | (tile[i + 1] << 16) | (tile[i + 2] << 8) | tile[i + 3]) >>> 0;
let changed = 0;
for (let i = 0; i < boot.screen.snapshot.length; i += 4) {
  if (word(boot.screen.snapshot, i) !== word(boot.rtcScreen.snapshot, i)) changed += 1;
}
console.log(`states differ in ${changed} dwords (probe 72 measured 14)`);

// ---- the CG handover -------------------------------------------------------------------------
// `probe 77` reads `global+0x0B = 0xC0` from frame 210 on. The port gets there through the view
// setup at 0x800A9D74 -> 0x80006810, which stores `(mode | 0xC0)` with mode 0 for its 0x18 argument,
// and the handover at 0x80002294 must then carry 0xC0 to the CG control register.
const handover = boot.steps.find((step) => step.at === 0x80002294);
const cgControl = handover?.detail?.cgControl;
const view = boot.cgView;
const hex2 = (value) => `0x${value.toString(16).toUpperCase().padStart(2, '0')}`;
console.log(
  `CG view (0x800A9D74 -> 0x80006810): global+0x0B ${hex2(view.global0b.before)} -> ` +
    `${hex2(view.global0b.after)}, CG control ${hex2(view.cgControl)}, config ` +
    `${view.matchesTwoDConfig ? 'agrees with probe 74' : 'DIFFERS from probe 74'}`,
);
console.log(
  cgControl
    ? `CG handover (0x80002294): before ${hex2(cgControl.before)}, masked ${hex2(cgControl.masked)}, ` +
        `restored ${hex2(cgControl.restored)}; CG control writes ${cgWrites.map(hex2).join(' -> ')}`
    : 'CG handover (0x80002294): step not found',
);
if (!view.matchesTwoDConfig) console.log(`  computed config ${JSON.stringify(view.computed)}`);
const cgOk =
  view.global0b.after === 0xc0 &&
  cgControl?.before === 0xc0 &&
  cgControl?.masked === 0xc0 &&
  cgControl?.restored === 0xc0 &&
  cgWrites.at(-1) === 0xc0;
console.log(cgOk ? 'CG MATCH' : 'CG NOT A MATCH');

// ---- the screen record ------------------------------------------------------------------------
// `probe 78` puts the fill between frames 480 and 490: at 480 the record is all zeros and
// `global+0x60` is 0, by 490 both are written. The bytes it fills from come from `0x800474B8`,
// which the port runs inside step 3 (`global-settings.js`) off the record it reads out of the
// cabinet's own NVRAM image, so the boot's record and global bytes are compared with the machine's
// directly - no replay.
const MACHINE_ARGS = { enabled: 0x00, mode: 0x00, arg3: 0x02, arg4: 0x02, first: 0x0f, second: 0x0f };
const MACHINE_RECORD =
  '000002020000000F01010000FFFFFF00FFFF00000000000F01010000FFFFFF00FFFF000000000000';
// `Array.from` first: `.map` on a Uint8Array returns a Uint8Array, which would coerce each formatted
// string back to a number and print the result in the wrong base.
const hexBytes = (bytes) =>
  Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
const replay = fillScreenRecord(new Uint8Array(0x28), MACHINE_ARGS);
const recordStep = boot.steps.find((step) => step.at === 0x80002254);
const bootRecord = recordStep?.detail?.bytes ?? [];
console.log(
  `screen record (0x80002254 -> 0x8004E2D4): step ${recordStep ? 'ran' : 'MISSING'}, ` +
    `${recordStep?.detail?.filled ? 'filled' : 'not filled'}, args ` +
    `${hexBytes([
      recordStep?.detail?.args?.enabled ?? 0,
      recordStep?.detail?.args?.mode ?? 0,
      recordStep?.detail?.args?.arg3 ?? 0,
      recordStep?.detail?.args?.arg4 ?? 0,
      recordStep?.detail?.args?.first ?? 0,
      recordStep?.detail?.args?.second ?? 0,
    ])}`,
);
console.log(`  boot    ${hexBytes(bootRecord)}`);
console.log(`  machine ${MACHINE_RECORD}  (probe 78, frame 490)`);
const MACHINE_GLOBAL = '000002020F0F0000000014';
const bootGlobal = [0x60, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a].map((at) =>
  settings.global.read8(at),
);
console.log(`  global  ${hexBytes(bootGlobal)}  (probe 78, frame 490)`);
console.log(`  replay  ${hexBytes(replay.bytes)}  (0x8004E2D4 alone, the six measured args)`);
const replayOk = hexBytes(replay.bytes) === MACHINE_RECORD;
const globalOk = hexBytes(bootGlobal) === MACHINE_GLOBAL;
const recordOk =
  Boolean(recordStep?.detail?.filled) &&
  bootRecord.length === 0x28 &&
  hexBytes(bootRecord) === MACHINE_RECORD &&
  globalOk &&
  replayOk;
console.log(recordOk ? 'RECORD MATCH' : 'RECORD NOT A MATCH');

// ---- the settings record and 0x80052554 -------------------------------------------------------
// The record the boot clamps is the one 0x800469A0 copied out of NVRAM, so it should be the cabinet's
// own 0x38 bytes - no stand-in anywhere.
const savedRecord = cabinet.subarray(0x20, 0x58);
const bootRecordSource = settings.image.record;
const savedOk = hexBytes(bootRecordSource) === hexBytes(savedRecord);
console.log(`  fixture ${CABINET_FIXTURE} sha256 ${cabinetHash.slice(0, 16)}...`);
console.log(`  boot record (NVRAM 0x20) ${hexBytes(bootRecordSource)}`);
console.log(`  saved record             ${hexBytes(savedRecord)}`);
console.log(savedOk ? 'SAVED RECORD MATCH' : 'SAVED RECORD NOT A MATCH');

// ---- 0x80042E94: the analog limits block ------------------------------------------------------
// probe 80 reads global+0x11 = 0 at frames 485-520 (so the 0x800432BC tail) and this whole 0x20-0x5F
// window: the five ADC reads, the pairs built from the record's limits, the slope and the four
// 0x0FFF tables derived from those reads. probe 81 backs the sysreg path the reads use - RAM 0..8
// stay zero while 0x7D000003 reads 0xF4, whose bit 2 is the ADC's EOC - so nothing here is excepted.
const MACHINE_ANALOG =
  '03FF0000000000000000000000000000' +
  '03FFF95C06A4800000000000044C000000000000044C000000000000044C000000000000044C00000000000000000000';
const ANALOG_WINDOW = 0x20;
const analogStep = boot.steps.find((step) => step.at === 0x80002258);
const analogDiff = [];
for (let i = 0; i < MACHINE_ANALOG.length / 2; i += 1) {
  const at = ANALOG_WINDOW + i;
  const ported = settings.image.players[at];
  const expected = parseInt(MACHINE_ANALOG.substr(i * 2, 2), 16);
  if (ported !== expected) {
    analogDiff.push(
      `+0x${at.toString(16)} port=${ported.toString(16).padStart(2, '0')} ` +
        `machine=${expected.toString(16).padStart(2, '0')}`,
    );
  }
}
const analogOk =
  analogStep?.ran === true &&
  analogDiff.length === 0 &&
  settings.global.read8(0x0e) === 0 &&
  settings.global.read8(0x0f) === 5 &&
  [0x54, 0x55, 0x56, 0x57, 0x58].every((at) => settings.global.read8(at) === 0);
console.log(
  `analog block (0x80002258 -> 0x80042E94): step ${analogStep?.ran ? 'ran' : 'MISSING'}, ` +
    `limits ${analogStep?.detail?.limits?.join(', ')}, signs ${analogStep?.detail?.signs?.join('')}, ` +
    `slope ${analogStep?.detail?.slope}, global+0x11 ${analogStep?.detail?.selector} -> branch ${analogStep?.detail?.branch}`,
);
const adcReads = analogStep?.detail?.adcReads ?? [];
console.log(
  `  adc reads ${adcReads.map((read) => `${read.channel}->0x${read.value.toString(16)}`).join(' ')} ` +
    '(one call behind: the CS at the end of each transfer starts the conversion)',
);
console.log(`  0x20-0x5F port    ${hexBytes(settings.image.players.subarray(0x20, 0x60))}`);
console.log(`  0x20-0x5F machine ${MACHINE_ANALOG}  (probe 80, frames 485-520)`);
console.log(
  `  ${analogDiff.length} of ${MACHINE_ANALOG.length / 2} bytes differ` +
    (analogDiff.length ? ' -> ' + analogDiff.join(', ') : ''),
);
console.log(analogOk ? 'ANALOG MATCH' : 'ANALOG NOT A MATCH');

// ---- 0x8000D2DC: the LAN bring-up -------------------------------------------------------------
// `probe 85` (frame 558, the first frame after the pool init and the COMRES pulse) gives the pool's
// header through +0x1D. That the other 7190 bytes are zero is arithmetic from the same run: its sum
// over the whole 0x1C34 bytes is 0x0285, which is exactly the header's own bytes (0x04 + 0x01 + 0xF0
// + 0x01 + 0xFC = 0x1F2) plus the two at +0x1E (0x25 + 0x6E = 0x93). +0x1E/0x1F change every frame
// from 558 on and are not this routine's stores, so the check covers +0x00..+0x1D and +0x20 on.
// `probe 86` and `probe 85` at frame 694 read LANC2 back: the ten stores survive except the four
// bytes at +0x0C..+0x0F, which the main loop reuses (0x04/0x08 alternating).
const MACHINE_LAN_HEADER = '000004000000000001F0000000000000000001FC00000000000000000000';
const MACHINE_LAN2 = [
  [0x04, 0x01],
  [0x05, 0x00],
  [0x0b, 0x20],
  [0x1c, 0x01],
  [0x1d, 0xfc],
];
const lanStep = boot.steps.find((step) => step.at === 0x80002268);
const lanHeader = lanStep?.detail?.pool?.header ?? '';
const lanBodyZero = settings.lan.pool.subarray(0x1e).every((byte) => byte === 0);
const lanSlots = Array.from(settings.lan.slots);
const lan2Diff = MACHINE_LAN2.filter(([at, value]) => bus.read8(0x7d050000 + at) !== value).map(
  ([at, value]) =>
    `+0x${at.toString(16)} port=${bus.read8(0x7d050000 + at).toString(16).padStart(2, '0')} ` +
    `machine=${value.toString(16).padStart(2, '0')}`,
);
const lanStatus = bus.read8(0x7d040040);
const lanOk =
  lanStep?.ran === true &&
  lanHeader === MACHINE_LAN_HEADER &&
  lanBodyZero &&
  lanSlots.length === 4 &&
  lanSlots.every((flag) => flag === 0xff) &&
  lan2Diff.length === 0 &&
  lanStatus === 0x60 &&
  lanStep.detail.polls.first.passes === 1 &&
  lanStep.detail.polls.second.passes === 1 &&
  // The pulse is relative to the shadow, which is not zero: it carries the ADC's CS/CONV/DI/SCLK
  // lines the analog step left at 0x0C, so the two stores are 0x0C (COMRES low) and 0x4C (high).
  lanStep.detail.comres.low === (lanStep.detail.comres.shadowBefore & ~0x40) &&
  lanStep.detail.comres.high === (lanStep.detail.comres.shadowBefore | 0x40) &&
  lanStep.detail.led === 0xff &&
  lanStep.detail.value === 0 &&
  settings.lan.time === null;
console.log(
  `LAN bring-up (0x80002268 -> 0x8000D2DC): step ${lanStep?.ran ? 'ran' : 'MISSING'}, ` +
    `pool ${lanStep?.detail?.pool?.bytes ?? 0} bytes, argument ${lanStep?.detail?.argument}, ` +
    `polls ${lanStep?.detail?.polls?.first?.passes}/${lanStep?.detail?.polls?.second?.passes}, ` +
    `0x7D040040 = 0x${lanStatus.toString(16).toUpperCase()} (probe 85: 0x60 from frame 558)`,
);
console.log(
  `  COMRES 0x7D010004 ${hex2(lanStep?.detail?.comres?.low ?? 0)} -> ` +
    `${hex2(lanStep?.detail?.comres?.high ?? 0)} (shadow ${hex2(lanStep?.detail?.comres?.shadowBefore ?? 0)}), ` +
    `LANC1+0x20 written ${lanStep?.detail?.control?.writes ?? 0}x, LED 0x7D010000 = ` +
    `${hex2(lanStep?.detail?.led ?? 0)}`,
);
console.log(`  0x00-0x1D port    ${lanHeader}`);
console.log(`  0x00-0x1D machine ${MACHINE_LAN_HEADER}  (probe 85, frame 558)`);
console.log(
  `  pool body 0x1E-0x1C33 ${lanBodyZero ? 'zero' : 'NOT ZERO'}, slot flags ` +
    `${lanSlots.map((f) => f.toString(16).padStart(2, '0')).join(' ')}  (probe 85: FF FF FF FF)`,
);
console.log(
  `  LANC2 +04/+05/+0B/+1C/+1D ${MACHINE_LAN2.map(([at]) => bus.read8(0x7d050000 + at).toString(16).padStart(2, '0')).join(' ')}` +
    `${lan2Diff.length ? ' -> ' + lan2Diff.join(', ') : ''}  (probe 85/86, frame 694)`,
);
console.log(lanOk ? 'LAN MATCH' : 'LAN NOT A MATCH');

// ---- 0x800531F4: the cabinet ID lookup ---------------------------------------------------------
// The chain probe 89 walked: 0x800465F0 copies NVRAM 0x00-0x0F, 0x800466F4 checks its checksum, and
// 0x800531F4 matches the 8-slot table at 0x80180340. The cabinet's own NVRAM starts `47 4B 37 31 33
// 00 00 00 19 98 4B 2A` = "GK713", zeros, 0x19, 0x98, "K*", so it matches slot 7 "GK713K*", whose
// slot bytes +4/+5 are 04/03 - and the machine's global+0x51/+0x50 are exactly 04/03 with +0x52 = 07
// (probe 89, frame 440). The match also copies the signature into global+0x44..0x4F, which probe 90
// reads as 47 4B 37 31 33 00 19 98 4B 2A 42 00 at frames 440 and 700.
const MACHINE_GAME_ID = '474B37313300000019984B2A4100A8C1';
const MACHINE_ID_BLOCK = '474B3731330019984B2A4200';
const MACHINE_ID_MONITOR = 0x04;
const MACHINE_ID_CABINET = 0x03;
const MACHINE_ID_INDEX = 0x07;
const gameId = boot.gameId;
const idBlock = [0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f]
  .map((at) => settings.global.read8(at).toString(16).toUpperCase().padStart(2, '0'))
  .join('');
const gameIdOk =
  gameId?.id === MACHINE_GAME_ID &&
  gameId.checksum.valid === true &&
  gameId.checksum.sum === 0x573e &&
  gameId.checksum.stored === 0xa8c1 &&
  gameId.halted === false &&
  gameId.table?.index === MACHINE_ID_INDEX &&
  gameId.table?.entry === 'GK713K*' &&
  gameId.monitor === MACHINE_ID_MONITOR &&
  gameId.cabinet === MACHINE_ID_CABINET &&
  gameId.index === MACHINE_ID_INDEX &&
  idBlock === MACHINE_ID_BLOCK;
console.log(
  `cabinet ID (0x800A6FE8: 0x800465F0 -> 0x800466F4 -> 0x800531F4): signature ${gameId?.id}, ` +
    `checksum ${gameId ? `0x${gameId.checksum.sum.toString(16).toUpperCase()}` : '--'} / ` +
    `stored ${gameId ? `0x${gameId.checksum.stored.toString(16).toUpperCase()}` : '--'} ` +
    `${gameId?.checksum.valid ? 'valid' : 'INVALID'}, slot ${gameId?.table?.index} ` +
    `"${gameId?.table?.entry}" -> global+0x51 ${gameId?.monitor} +0x50 ${gameId?.cabinet} ` +
    `+0x52 ${gameId?.index}`,
);
console.log(`  NVRAM 0x00-0x0F  ${gameId?.id}  (probe 89: the fixture's own bytes)`);
console.log(`  global+0x44-0x4F ${idBlock}  (probe 90, frames 440 and 700)`);
console.log(gameIdOk ? 'GAME ID MATCH' : 'GAME ID NOT A MATCH');

// ---- 0x80046624 / 0x800A6E78: how a cabinet's ID gets set -------------------------------------
// The machine reaches the install routine only from 0x800021DC: when the JVS bring-up at 0x800A7A8C
// returns -1, it runs 0x800A6CB4 (pattern the NVRAM via 0x80046850, JVS-read the ID with command
// 0x71, write it, match it) and then hangs at 0x800021EC. On this cabinet 0x800021D4 branched
// away, so the path never ran here and the ID in NVRAM is whatever the cabinet was configured with.
// The check therefore starts from a blank device (all zeros) - what 0x80046850's pattern or an unset
// device leaves - installs the fixture's ID, and requires the write to reproduce the fixture image.
const fixtureId = new Uint8Array(readFileSync('port/fixtures/thrilldgkk-m48t58.bin')).subarray(0, 16);
const installBus = createBusStub({ nvram: new Uint8Array(TIMEKEEPER.size) });
const beforeId = readGameId(installBus);
const beforeGate = verifyGameId(beforeId);
const installed = installGameId(installBus, createSettingsState(), fixtureId);
const afterId = readGameId(installBus);
const afterGate = verifyGameId(afterId);
const untouched = [0x10, 0x11, 0x12, 0x13, 0x1e, 0x1f, 0xff0, 0x1fff].every(
  (at) => installBus.read8(TIMEKEEPER.base + at) === 0,
);
const corruptId = Uint8Array.from(fixtureId);
corruptId[0x08] ^= 0xff;
const corruptBus = createBusStub({ nvram: new Uint8Array(TIMEKEEPER.size) });
installGameId(corruptBus, createSettingsState(), corruptId);
const corruptGate = verifyGameId(readGameId(corruptBus));
const idWriteOk =
  beforeId.every((byte) => byte === 0) &&
  beforeGate.valid === false &&
  installed.write.at === '0x80046624' &&
  installed.write.nvram === '0x7d020000' &&
  afterId.every((byte, i) => byte === fixtureId[i]) &&
  afterGate.valid === true &&
  installed.match.index === MACHINE_ID_INDEX &&
  installed.match.monitor === MACHINE_ID_MONITOR &&
  installed.match.cabinet === MACHINE_ID_CABINET &&
  untouched &&
  corruptGate.valid === false;
console.log(
  `install (0x80046624 -> 0x800A6E78): blank -> ${beforeGate.valid ? 'VALID' : 'invalid'}, ` +
    `after ${installed.write.bytes} bytes ${Array.from(afterId, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('')} ` +
    `(${afterGate.valid ? 'valid' : 'INVALID'}) = fixture, slot ${installed.match.index} ` +
    `+0x51 ${installed.match.monitor} +0x50 ${installed.match.cabinet}, ` +
    `0x10+ untouched ${untouched ? 'yes' : 'NO'}, corrupt ID -> ${corruptGate.valid ? 'VALID' : 'invalid'}`,
);
console.log(idWriteOk ? 'ID WRITE MATCH' : 'ID WRITE NOT A MATCH');

// ---- 0x800282D0: the 2D view, written through the global block -----------------------------------
// The init call at 0x80002288 stores six halfwords at global+0x330..0x33A, reads them back with `lhz`
// and stores the read-backs into the K037122's registers 0x20..0x2A. Probe 91 (frames 590-700) and
// probe 92 (frame 590) read 70FD 50FE 0000 0010 0010 0000 at both - and probe 92 shows the values
// absent at frame 500, so the routine runs after the console. The port keeps the end-stage writers
// last to reproduce the measured frame 420/460 (probe 87), so what this checks is the step's own
// read-back, plus that those writers still leave the frame-420 scroll in the register file.
// The probe prints bytes, so its `70FD 50FE` is the halfwords 0xFD70 0xFE50 in the comparison.
const MACHINE_2D_VIEW = 'fd70 fe50 0000 1000 1000 0000';
// Frames 420/460, before the init calls: probe 94 has the scroll pair unchanged from frame 214
// and probe 91 reads global+0x330 as zero there (the geometry only arrives at ~470).
const FRAME_420_2D = 'fd70 0e50 0000 1000 1000 0000';
const FRAME_420_GLOBAL = '0000 0000 0000 0000 0000 0000';
const hex16 = (values) => Array.from(values, (v) => v.toString(16).padStart(4, '0')).join(' ');
const viewStep = boot.steps.find((step) => step.at === 0x80002288);
const viewGlobal = hex16(Array.from({ length: 6 }, (_, i) => settings.global.read16(0x330 + i * 2)));
const finalRegs = hex16(Array.from({ length: 6 }, (_, i) => bus.k001604.read16(0x20 + i * 2)));
const snapshotRegs = hex16(Array.from({ length: 6 }, (_, i) => portRegs.read16(0x20 + i * 2)));
const snapshotGlobal = hex16(boot.snapshot.global);
const viewOk =
  viewStep?.ran === true &&
  viewStep.target === 0x800282d0 &&
  hex16(viewStep.detail.global) === MACHINE_2D_VIEW &&
  hex16(viewStep.detail.regs) === MACHINE_2D_VIEW &&
  // The boot's end state is one moment: the routine's values in both places.
  finalRegs === MACHINE_2D_VIEW &&
  viewGlobal === MACHINE_2D_VIEW &&
  // And the recorded moment is the other one: frame 420's scroll, before the init calls.
  snapshotRegs === FRAME_420_2D &&
  snapshotGlobal === FRAME_420_GLOBAL &&
  viewStep.detail.unported.length === 3 &&
  // 0x8000228C and 0x80002290 are steps now, so nothing is left between this step and 0x80002294.
  boot.steps.find((step) => step.at === 0x80002294).gaps.length === 0;
console.log(
  `2D view (0x80002288 -> 0x800282D0): end state global+0x330 ${viewGlobal}, regs 0x20-0x2A ` +
    `${finalRegs} (probe 91/92, frames 590-700); recorded moment regs 0x20-0x2A ${snapshotRegs}, ` +
    `global+0x330 ${snapshotGlobal} (frames 420/460, probe 94: unchanged from frame 214)`,
);
console.log(viewOk ? '2D VIEW MATCH' : '2D VIEW NOT A MATCH');

// ---- the last three init calls: the object table, the game state, and `isync` -----------------------
// Probe 95 places all three between frames 580 and 600: the object table's head reads 0x80300A3C at
// frames 600, 620 and 700, and the block at 0x80300B6C reads 00000000 FFFFFFFF. The twelve words the
// first routine zeroes were already zero at frame 500, and global+0x115 reads 0x01 at frame 600 (the
// frame code writes it), so this compares the routines' writes rather than the boot's end state.
const objectStep = boot.steps.find((step) => step.at === 0x8000228c);
const stateStep = boot.steps.find((step) => step.at === 0x80002290);
const isyncStep = boot.steps.find((step) => step.at === 0x8000229c);
const recordWrites = objectStep?.detail?.writes ?? [];
const expectedRecords = [];
for (let record = 0; record < 6; record += 1) {
  expectedRecords.push(0x80300a3c + record * 0x30 + 0x24, 0x80300a3c + record * 0x30 + 0x28);
}
const recordAddresses = recordWrites.slice(1).map((w) => w.address);
const blockBytes = (stateStep?.detail?.block?.bytes ?? [])
  .map((byte) => byte.toString(16).padStart(2, '0'))
  .join('');
const bootCallsOk =
  boot.stage === 'init-complete' &&
  boot.steps.length === 16 &&
  boot.unported.length === 0 &&
  boot.next === null &&
  objectStep?.ran === true &&
  objectStep.target === 0x8004faf4 &&
  objectStep.detail.head.address === 0x80300b5c &&
  objectStep.detail.head.value === 0x80300a3c &&
  recordWrites.length === 13 &&
  recordWrites.slice(1).every((write) => write.value === 0) &&
  recordAddresses.join(' ') === expectedRecords.join(' ') &&
  stateStep?.ran === true &&
  stateStep.target === 0x800506d8 &&
  blockBytes === '00000000ffffffff' &&
  stateStep.detail.slot.address === 0x80300b74 &&
  stateStep.detail.slot.value === 0 &&
  stateStep.detail.global.length === 7 &&
  settings.global.read8(0x114) === 0 &&
  settings.global.read8(0x115) === 0 &&
  settings.global.read8(0x11c) === 0 &&
  settings.global.read8(0x11f) === 0 &&
  settings.global.read16(0x120) === 0 &&
  isyncStep?.ran === true &&
  isyncStep.target === 0x80001158 &&
  isyncStep.detail.instructions === 2 &&
  isyncStep.detail.busWrites === 0;
console.log(
  `last calls (0x8000228C/0x80002290/0x8000229C): object head 0x${(objectStep?.detail?.head?.value ?? 0).toString(16)} ` +
    `at 0x${(objectStep?.detail?.head?.address ?? 0).toString(16)}, ${recordWrites.length - 1} zero record words, ` +
    `status block ${blockBytes} at 0x80300B6C, slot 0, isync ${isyncStep?.detail?.instructions} instructions / ` +
    `${isyncStep?.detail?.busWrites} bus writes (probe 95, frames 580-600), stage ${boot.stage}`,
);
console.log(bootCallsOk ? 'BOOT CALLS COMPLETE' : 'BOOT CALLS NOT COMPLETE');

// ---- 0x800A6AF4: the display timing choice -----------------------------------------------------
// Five instructions: `cmpli r0,1` and `cmpli cr1,r0,2` on global+0x51, and a tail call to 0x8004C414
// with r3 = 0x4B00 when either matches. `probe 87` reads that byte as 0x04 from frame 440 to the end
// of the run, so neither test matches: the routine returns 0x4B00 itself and never reaches the
// display timing stores at 0x3FFFFFC0. The two instructions after the call (0x80002270-0x80002280)
// store global+0x2C = 1 only when global+0x0E is non-zero, and the analog step left it at 0.
const MACHINE_CABINET_MODE = 0x04;
const timingStep = boot.steps.find((step) => step.at === 0x8000226c);
const timingSelector = timingStep?.detail?.selector ?? null;
const timingOk =
  timingStep?.ran === true &&
  timingStep.value === 0x4b00 &&
  timingStep.detail.argument === 0x4b00 &&
  timingStep.detail.tailCall === null &&
  // The selector is no longer a stand-in: 0x800531F4 writes it from the cabinet table, so it has to
  // be the machine's 0x04 rather than merely "not 1 or 2".
  timingSelector === MACHINE_CABINET_MODE &&
  !timingStep.detail.modes.includes(MACHINE_CABINET_MODE) &&
  settings.global.read8(0x0e) === 0;
console.log(
  `display timing (0x8000226C -> 0x800A6AF4): step ${timingStep?.ran ? 'ran' : 'MISSING'}, ` +
    `global+0x51 port ${timingSelector} / machine ${MACHINE_CABINET_MODE} (probe 87, frames 440-700), ` +
    `r3 ${timingStep?.detail?.argument ?? 0} -> ` +
    `${timingStep?.detail?.tailCall ? '0x8004C414' : 'returned, 0x8004C414 not reached'}`,
);
console.log(
  `  global+0x0E ${settings.global.read8(0x0e).toString(16).padStart(2, '0')}: the caller's ` +
    '0x80002270 test stores global+0x2C only when it is non-zero, so nothing follows this call',
);
console.log(timingOk ? 'DISPLAY TIMING MATCH' : 'DISPLAY TIMING NOT A MATCH');

// ---- 0x800891C4: two global-block fields cleared ------------------------------------------------
// Four instructions and no hardware: `stw r0,0x3C(r3)` and `stb r0,0x18(r3)`. `probe 88` reads both
// on the machine - +0x3C is 0x00000000 at every sample from frame 480 to 700, +0x18 is 0x00 until
// frame 590 and 0x01 from 592 on (the main loop's) - and the init calls finish around frame 557.
// So the machine's bytes are already zero when this runs and cannot show the clear itself; the check
// seeds both fields non-zero and requires the routine to zero them, and separately requires the
// boot's own state to end at zero.
const resetStep = boot.steps.find((step) => step.at === 0x80002284);
const seeded = new GlobalBlock();
seeded.write32(0x3c, 0x12345678);
seeded.write8(0x18, 0xab);
const seededResult = clearFrameState({ global: seeded });
const runningGlobal = (value) => `0x${(value >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
const resetOk =
  resetStep?.ran === true &&
  resetStep.detail.cleared?.length === 2 &&
  settings.global.read32(0x3c) === 0 &&
  settings.global.read8(0x18) === 0 &&
  seeded.read32(0x3c) === 0 &&
  seeded.read8(0x18) === 0 &&
  seededResult.cleared[0].before === 0x12345678 &&
  seededResult.cleared[1].before === 0xab;
console.log(
  `frame state (0x80002284 -> 0x800891C4): step ${resetStep?.ran ? 'ran' : 'MISSING'}, ` +
    `boot global+0x3C ${runningGlobal(settings.global.read32(0x3c))} / +0x18 ` +
    `${settings.global.read8(0x18).toString(16).padStart(2, '0')}; seeded ` +
    `${runningGlobal(seededResult?.cleared[0]?.before ?? 0)} / ` +
    `${(seededResult?.cleared[1]?.before ?? 0).toString(16).padStart(2, '0')} -> ` +
    `${runningGlobal(seeded.read32(0x3c))} / ${seeded.read8(0x18).toString(16).padStart(2, '0')}`,
);
console.log(
  '  probe 88: +0x3C is 0x00000000 at frames 480-700 and +0x18 is 0x00 until frame 590, 0x01 from 592',
);
console.log(resetOk ? 'FRAME STATE MATCH' : 'FRAME STATE NOT A MATCH');

const writerStep = boot.steps.find((step) => step.at === 0x80002228);
const writerSkipped = boot.skipped.includes(0x80002228);
const writerOk = writerStep !== undefined && writerStep.ran === false && writerSkipped;
console.log(
  `0x80002228 -> 0x80052554: ${writerStep ? (writerStep.ran ? 'ran' : 'skipped') : 'MISSING'}` +
    `${writerOk ? ' (probe 79: the cabinet record has no 0xFF field, so the machine does not take it)' : ''}`,
);

// The screen only runs on a record with 0xFF fields, which no measured cabinet has. Run it anyway on
// a scratch copy of the cabinet image with those seven fields cleared, and compare what it writes
// with the cabinet's own values: that is the check the routine can be held to.
const scratch = createBusStub({ nvram: Uint8Array.from(cabinet) });
for (let i = 0; i < 7; i += 1) scratch.write8(0x7d020020 + 0x20 + i, 0xff);
const defaults = applyDefaultSettings(scratch);
// Record 0x20-0x26 is NVRAM 0x40-0x46: the NVRAM read starts at 0x20, so a record offset is that
// offset inside the copy, and the copy's 0x20 lands at NVRAM 0x40.
const writtenFields = scratch.timekeeper.bytes.subarray(0x40, 0x47);
let sameDefaults = 0;
const defaultDiffs = [];
for (let i = 0; i < 7; i += 1) {
  if (writtenFields[i] === savedRecord[0x20 + i]) sameDefaults += 1;
  else {
    defaultDiffs.push(
      `rec[0x${(0x20 + i).toString(16)}]=${writtenFields[i].toString(16).padStart(2, '0')}` +
        ` saved=${savedRecord[0x20 + i].toString(16).padStart(2, '0')}`,
    );
  }
}
console.log(
  `0x80052554 on an unset record: writes ${hexBytes(writtenFields)} at record 0x20..0x26 ` +
    `(${defaults.written.length} fields, menu count ${defaults.menu.count}), ${sameDefaults}/7 equal ` +
    `to the saved record${defaultDiffs.length ? ' -> ' + defaultDiffs.join(', ') : ''}`,
);
const flushedOk =
  hexBytes(scratch.timekeeper.bytes.subarray(0x20, 0x58)) ===
  hexBytes(Uint8Array.from(defaults.record));

const ok =
  regDiff === 0 &&
  charDiffs[0].differing === 0 &&
  charDiffs[1].differing === 0 &&
  first.clutDiff === 0 &&
  first.mapDiff === 0 &&
  first.differing === 0 &&
  second.clutDiff === 0 &&
  second.mapDiff === 0 &&
  second.differing === 0 &&
  changed === 14 &&
  cgOk &&
  recordOk &&
  savedOk &&
  writerOk &&
  flushedOk &&
  analogOk &&
  lanOk &&
  timingOk &&
  resetOk &&
  gameIdOk &&
  idWriteOk &&
  viewOk &&
  bootCallsOk;
console.log(
  ok
    ? 'MATCH'
    : `NOT A MATCH (registers ${regDiff}, char ${charDiffs[0].differing}/${charDiffs[1].differing}, ` +
      `frame 420 clut ${first.clutDiff} map ${first.mapDiff} frame ${first.differing}, ` +
      `frame 460 clut ${second.clutDiff} map ${second.mapDiff} frame ${second.differing}, ` +
      `states ${changed})`,
);
process.exit(ok ? 0 : 1);
