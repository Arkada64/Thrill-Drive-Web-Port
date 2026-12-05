/**
 * Does the port's EXT0 frame path do what the machine did, on the port's own bus?
 *
 * Everything below runs against `createBusStub` - the device model the boot itself uses - and the
 * last section drives it from a real `bootSequence` result, so a vblank is delivered end to end:
 * dispatcher -> 0x8000202C -> the CG board's shared RAM and comm register -> global block.
 *
 * The reference is three probes, not the disassembly:
 *
 *   probe96  every frame 500-800: the counter, the gate, the list cursor, the list head, the
 *            second gate's counter, and the DSP's PC/I0/I4
 *   probe97  the comm register and the descriptor's two handshake bytes, 588-640
 *   probe98  the list's first 32 bytes, 590-604
 *
 *   node tools/verify-frame.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { GlobalBlock } from '../port/src/global-block.js';
import { createBusStub } from '../port/src/sysreg.js';
import { bootSequence, createSettingsState } from '../port/src/boot.js';
import { capture2d } from '../port/src/two-d-snapshot.js';
import {
  MEASURED_FRAME,
  createFrameRunner,
  createFrameState,
  dispatchExternal,
  frameBusFrom,
  bankDecision,
  vblankFrame,
  DESCRIPTOR,
  DMA3_BIT,
  EXT0_BIT,
  FRAME,
  LIST_BASE,
  SPUT_BIT,
} from '../port/src/frame-path.js';
import { CHANNEL_UNPORTED, listForDsp } from '../port/src/sharc-stream.js';
import {
  CLOCKS_PER_FRAME,
  LINES_PER_FRAME,
  FRAME_HZ,
  FRAME_MICROSECONDS,
  VOODOO_SCREEN,
  advanceClock,
  createVblankClock,
} from '../port/src/vblank.js';

const hex = (bytes, width = 8) => {
  let out = '';
  for (let i = 0; i < bytes.length; i += width / 2) {
    out += bytes.slice(i, i + width / 2).map((b) => b.toString(16).padStart(2, '0')).join('') + ' ';
  }
  return out.trim().toUpperCase();
};

const busBytes = (bus, length) => Array.from({ length }, (_, i) => bus.read8(LIST_BASE + i));

/** A fresh machine: the port's real bus, with the real CG board behind it. */
const machine = () => frameBusFrom(createBusStub());

// ---- 1. the dispatcher --------------------------------------------------------------------------
const arms = [
  [EXT0_BIT, 'ext0'],
  [SPUT_BIT, 'sput'],
  [DMA3_BIT, 'dma3'],
  [EXT0_BIT | SPUT_BIT | DMA3_BIT, 'ext0'],
  [0, 'wedge'],
].map(([exisr, expected]) => {
  const result = dispatchExternal(machine(), createFrameState(new GlobalBlock(), { bootFlag: 0 }), exisr);
  return { exisr, expected, arm: result.arm, handler: result.handler };
});
const dispatchOk = arms.every((arm) => arm.arm === arm.expected);

// ---- the flag-clear path: no counter write, the handover still runs -----------------------------
const noFlagGlobal = new GlobalBlock();
noFlagGlobal.write32(FRAME.counter, 0xffffffff);
const noFlagState = createFrameState(noFlagGlobal, { bootFlag: 0 });
const noFlag = vblankFrame(machine(), noFlagState);
const noFlagOk =
  noFlag.entered === false &&
  noFlagGlobal.read32(FRAME.counter) === 0xffffffff &&
  noFlagState.descriptor.cursor === LIST_BASE &&
  noFlag.handover.at === '0x80006720' &&
  noFlag.record === null;

// ---- 2. frame 590 -> 591 ------------------------------------------------------------------------
const measuredBus = machine();
const measuredGlobal = new GlobalBlock();
const measuredState = createFrameState(measuredGlobal, { bootFlag: 1, commitByte: 0 });
measuredGlobal.write32(FRAME.counter, MEASURED_FRAME.before.counter);
measuredGlobal.write32(FRAME.depth, 0);
measuredGlobal.write32(FRAME.listFlag, 0);
measuredGlobal.write32(FRAME.prologueCounter, 1);
measuredGlobal.write8(FRAME.commitFlag, 1);
measuredGlobal.write16(FRAME.gate, 0);
measuredState.descriptor.cursor = MEASURED_FRAME.before.cursor;
measuredState.descriptor.write32(DESCRIPTOR.statusWord, MEASURED_FRAME.statusWord);
measuredState.descriptor.write8(DESCRIPTOR.handshakeByte, 0x00);
measuredState.descriptor.write16(DESCRIPTOR.handshakeHalf, 0x3013);

const frame = vblankFrame(measuredBus, measuredState);
const produced = busBytes(measuredBus, 0x20);
const byteMatch = produced.length === MEASURED_FRAME.bytes.length && produced.every((b, i) => b === MEASURED_FRAME.bytes[i]);
const measuredOk =
  frame.entered === true &&
  measuredGlobal.read32(FRAME.counter) === MEASURED_FRAME.after.counter &&
  measuredState.descriptor.cursor === MEASURED_FRAME.after.cursor &&
  byteMatch &&
  frame.builtList === true &&
  frame.handshake.at === '0x80009050' &&
  measuredState.descriptor.read8(DESCRIPTOR.handshakeByte) === 0x80 &&
  measuredState.descriptor.read16(DESCRIPTOR.handshakeHalf) === 0x3113 &&
  measuredGlobal.read8(FRAME.commitFlag) === 1 &&
  measuredGlobal.read16(FRAME.gate) === 0;

// ---- 3. the counter parity, replayed against probe96's frames 594-619 ---------------------------
const parityBus = machine();
const parityGlobal = new GlobalBlock();
const parityState = createFrameState(parityGlobal, { bootFlag: 1 });
parityGlobal.write32(FRAME.counter, 0x01); // so the first replayed frame produces counter 2
parityGlobal.write32(FRAME.prologueCounter, 0);
parityGlobal.write8(FRAME.commitFlag, 1);
const parityRows = [];
// One extra frame, because the first row is the counter-2 step that seeds the measured window.
for (let step = 0; step <= MEASURED_FRAME.parity.length; step += 1) {
  vblankFrame(parityBus, parityState);
  parityRows.push([parityGlobal.read32(FRAME.counter), parityGlobal.read32(FRAME.prologueCounter)]);
}
const parityMatch = MEASURED_FRAME.parity.every(
  ([counter, prologue], index) =>
    parityRows[index + 1][0] === counter && parityRows[index + 1][1] === prologue,
);
if (!parityMatch) {
  MEASURED_FRAME.parity.forEach(([counter, prologue], index) => {
    const row = parityRows[index + 1];
    if (row[0] !== counter || row[1] !== prologue) {
      console.log(`  parity miss at counter ${counter.toString(16)}: machine ${prologue}, port ${row[1]} (port counter ${row[0].toString(16)})`);
    }
  });
}

// ---- 4. the handshake differential --------------------------------------------------------------
const handshakeBus = machine();
const handshakeState = createFrameState(new GlobalBlock(), { bootFlag: 1 });
handshakeBus.board.writeCommFromDsp(0, 0x00);
const agree = bankDecision(handshakeBus, handshakeState.descriptor);
handshakeBus.board.writeCommFromDsp(0, 0x80);
const disagree = bankDecision(handshakeBus, handshakeState.descriptor);
const handshakeOk = agree.result === 0 && disagree.result === 0x80;

// ---- 5. the channel ----------------------------------------------------------------------------
// The CG board hands the DSP the bank the host is *not* looking at, so a flip hands over the bank
// the host filled before it: the list the DSP walks is one frame behind the one being built.
const lagBus = machine();
const lagGlobal = new GlobalBlock();
const lagState = createFrameState(lagGlobal, { bootFlag: 1, commitByte: 0 });
lagGlobal.write8(FRAME.commitFlag, 1);
lagBus.board.writeCommFromDsp(0, 0x00);
lagGlobal.write32(FRAME.counter, 0xffffffff); // so this frame produces counter 0, which is even
vblankFrame(lagBus, lagState);
const frame1Halves = Array.from({ length: 0x10 }, (_, i) => lagBus.read16(LIST_BASE + i * 2));
const dspAfterFirst = listForDsp(lagBus.board, 0x20);
lagBus.board.writeCommFromDsp(0, 0x80);
lagGlobal.write32(FRAME.counter, 0xffffffff);
vblankFrame(lagBus, lagState);
const dspAfterSecond = listForDsp(lagBus.board, 0x20);
const lagOk =
  dspAfterFirst.every((half) => half === 0) &&
  dspAfterSecond.length === frame1Halves.length &&
  dspAfterSecond.every((half, i) => half === frame1Halves[i]) &&
  frame1Halves[0] === 0x0002 &&
  frame1Halves[1] === 0x0003;
// And the handover's own state: one flip happened, and the list is 0x20 bytes long.
const channelOk =
  lagOk &&
  measuredBus.board.bank === 1 &&
  measuredState.descriptor.cursor - LIST_BASE === 0x20 &&
  CHANNEL_UNPORTED.length === 4;

// ---- 6. end to end: a real boot, then frames on the same bus ------------------------------------
// A factory image fails the gate at 0x800A7194 (`verify-console` says so at length), so the saved
// cabinet the other checks use is the fixture here too.
const cabinet = new Uint8Array(readFileSync('port/fixtures/thrilldgkk-m48t58.bin'));
const cabinetHash = createHash('sha256').update(cabinet).digest('hex');
if (cabinetHash !== '14a8fbdbe4b2fd2ea6b85a51e07fe8d3f0031c67fd1f823c4706d97acbf5e2fe') {
  console.error(`fixture is sha256 ${cabinetHash}, expected the saved cabinet image`);
  process.exit(1);
}
const bootBus = createBusStub({ nvram: cabinet });
const bootSettings = createSettingsState();
const boot = bootSequence(bootBus, { us: 0 }, bootSettings);
const chipBefore = JSON.stringify(capture2d(bootBus, bootSettings));
const runner = createFrameRunner(bootBus, bootSettings);
// Four frames of *time*, so the cadence comes from vblank.js rather than from four calls.
const driven = runner.runFrames(4).frames;
const chipAfter = JSON.stringify(capture2d(bootBus, bootSettings));
const endToEnd = busBytes(bootBus, 0x20);
const listFlag = bootSettings.global.read32(FRAME.listFlag);
const recordHigh = [
  (listFlag >>> 16) & 0xff, listFlag & 0xff,
  Math.floor(listFlag / 0x10000) & 0xff, listFlag & 0xff,
];
const endToEndOk =
  boot.stage === 'init-complete' &&
  driven.every((result) => result.arm === 'ext0' && result.frame.entered === true) &&
  driven.map((result) => result.frame.counter.after).join(',') === '1,2,3,4' &&
  driven.map((result) => result.frame.builtList).join(',') === 'false,true,false,true' &&
  bootSettings.global.read32(FRAME.counter) === 4 &&
  bootSettings.global.read16(FRAME.gate) === 0 &&
  runner.state.descriptor.cursor === 0x78000020 &&
  // The marker and header are the measured ones; the record is this boot's own descriptor word.
  endToEnd.slice(0, 0x10).every((byte, i) => byte === MEASURED_FRAME.bytes[i]) &&
  endToEnd[0x10] === 0x00 && endToEnd[0x11] === 0x01 &&
  endToEnd[0x16] === 0xff && endToEnd[0x17] === 0xff &&
  endToEnd[0x12] === (listFlag >>> 16) & 0xff &&
  endToEnd[0x14] === listFlag & 0xff &&
  endToEnd.slice(0x18, 0x1c).join(',') === endToEnd.slice(0x1c, 0x20).join(',') &&
  chipBefore === chipAfter &&
  // The prologue's three watchdog stores, and the CG handover on the same frame: the masked pulse
  // on the CG control byte and the 2D chip's register 0x12 - the routine boot.js already ports.
  driven[1].frame.writes.filter((write) => write.address === 0x7d010006).length === 3 &&
  driven[1].frame.handover.register12 === 0 &&
  driven[1].frame.handover.cgControl.before === 0xc0 &&
  driven[1].frame.handover.cgControl.masked === 0xc0 &&
  driven[1].frame.handover.cgControl.restored === 0xc0;

// ---- 7. the vblank cadence ---------------------------------------------------------------------
// probe99's own numbers (`tools/mame0289/probe99.lua`, `run99.log`). The stamps are
// `manager.machine.time` in microseconds at the frames it printed; the counters are `global+0x30`
// on the same frames.
const MEASURED_STAMPS = [
  [560, 9_642_091],
  [570, 9_813_291],
  [580, 9_984_491],
  [590, 10_155_691],
  [600, 10_326_891],
  [610, 10_498_091],
  [620, 10_669_291],
  [630, 10_840_491],
  [640, 11_011_691],
  [650, 11_182_891],
  [660, 11_354_091],
  [670, 11_525_291],
  [680, 11_696_491],
  [690, 11_867_691],
  [700, 12_038_891],
];
const MEASURED_COUNTERS = [
  [600, 0x09],
  [610, 0x13],
  [620, 0x1d],
  [630, 0x27],
  [640, 0x31],
  [650, 0x3b],
  [660, 0x45],
  [670, 0x4f],
  [680, 0x59],
  [690, 0x63],
  [700, 0x6d],
];
// The period is exact, so the model's period has to be the measured one, not a rounded 58.05 Hz.
const spanFrames = MEASURED_STAMPS.at(-1)[0] - MEASURED_STAMPS[0][0];
const spanUs = MEASURED_STAMPS.at(-1)[1] - MEASURED_STAMPS[0][1];
const measuredPeriodUs = spanUs / spanFrames;
const stampsOk = MEASURED_STAMPS.every(
  ([frame, us]) => us - MEASURED_STAMPS[0][1] === (frame - MEASURED_STAMPS[0][0]) * FRAME_MICROSECONDS,
);
const countersOk = MEASURED_COUNTERS.every(
  ([frame, counter]) => counter === MEASURED_COUNTERS[0][1] + (frame - MEASURED_COUNTERS[0][0]),
);
const timingOk =
  CLOCKS_PER_FRAME === 273920 &&
  VOODOO_SCREEN.htotal === 644 &&
  VOODOO_SCREEN.lineHz === 25000 &&
  FRAME_MICROSECONDS === 17120 &&
  Math.abs(FRAME_HZ - 58.4112) < 0.0001 &&
  VOODOO_SCREEN.visibleWidth === 512 &&
  VOODOO_SCREEN.visibleHeight === 384 &&
  Number.isInteger(FRAME_MICROSECONDS) &&
  measuredPeriodUs === FRAME_MICROSECONDS;

// The clock itself: nothing early, one exactly on the period, batches when time jumps.
const clock = createVblankClock();
const early = advanceClock(clock, FRAME_MICROSECONDS - 1);
const onTime = advanceClock(clock, 1);
const batch = advanceClock(clock, 2 * FRAME_MICROSECONDS + 5000);
const longRun = createVblankClock();
for (let index = 0; index < 200; index += 1) advanceClock(longRun, FRAME_MICROSECONDS);
const clockPrecise =
  early.length === 0 &&
  onTime.length === 1 &&
  onTime[0].atUs === FRAME_MICROSECONDS &&
  batch.length === 2 &&
  batch[0].atUs === 2 * FRAME_MICROSECONDS &&
  batch[1].atUs === 3 * FRAME_MICROSECONDS &&
  longRun.delivered === 200 &&
  longRun.nowUs === 200 * FRAME_MICROSECONDS &&
  longRun.nextVblankUs === 201 * FRAME_MICROSECONDS;

// And the runner: a delivery per frame of time, one counter increment per delivery.
const cadenceRunnerBus = machine();
const cadenceGlobal = new GlobalBlock();
const cadenceRunner = createFrameRunner(cadenceRunnerBus, { global: cadenceGlobal });
const halfFrame = cadenceRunner.advance(FRAME_MICROSECONDS - 1);
const oneFrame = cadenceRunner.advance(1);
const threeFrames = cadenceRunner.advance(3 * FRAME_MICROSECONDS);
const cadenceOk =
  halfFrame.frames.length === 0 &&
  oneFrame.frames.length === 1 &&
  oneFrame.frames[0].index === 1 &&
  oneFrame.frames[0].atUs === FRAME_MICROSECONDS &&
  oneFrame.frames[0].arm === 'ext0' &&
  threeFrames.frames.length === 3 &&
  threeFrames.frames[2].index === 4 &&
  cadenceGlobal.read32(FRAME.counter) === 4 &&
  // even counters build, odd ones do not: the same rule the probe replay checks
  oneFrame.frames[0].frame.builtList === false &&
  threeFrames.frames[0].frame.builtList === true &&
  threeFrames.frames[1].frame.builtList === false &&
  threeFrames.frames[2].frame.builtList === true;

// ---- report ------------------------------------------------------------------------------------
for (const arm of arms) {
  console.log(`dispatch EXISR=${arm.exisr.toString(16).padStart(8, '0')} -> ${arm.arm} (${arm.handler})`);
}
console.log(`flag clear: counter 0x${noFlagGlobal.read32(FRAME.counter).toString(16)} (unchanged), cursor 0x${noFlagState.descriptor.cursor.toString(16)}, handover ${noFlag.handover.at}`);
console.log(
  `frame 590->591: counter ${frame.counter.before.toString(16)} -> ${frame.counter.after.toString(16)}, ` +
    `cursor 0x${frame.cursor.before.toString(16)} -> 0x${frame.cursor.after.toString(16)}, ` +
    `handshake ${frame.handshake.at}, header ${frame.header.written}, record ${frame.record.written}`,
);
console.log(`  machine 591: ${hex(MEASURED_FRAME.bytes)}`);
console.log(`  port    591: ${hex(produced)}`);
console.log(
  `parity: ${parityRows.length} frames replayed, ${MEASURED_FRAME.parity.length} pairs compared ` +
    `(counter 3..1C against probe96), ${parityMatch ? 'series match' : 'series differs'}`,
);
console.log(`handshake: agree=${agree.result} disagree=0x${disagree.result.toString(16)}, shadow pair 0x3013/0x00 -> 0x3113/0x80`);
console.log(
  `channel: DSP bank before the flip is empty (${dspAfterFirst.every((half) => half === 0)}), after ` +
    `the next flip it holds the previous frame's ${dspAfterSecond.filter((half) => half !== 0).length}/16 ` +
    `halfwords; list ${measuredState.descriptor.cursor - LIST_BASE} bytes, ${CHANNEL_UNPORTED.length} unported`,
);
console.log(
  `end to end: boot ${boot.stage} on the real bus, 4 frames of time -> counters ` +
    `${driven.map((result) => result.frame.counter.after).join(',')}, built ` +
    `${driven.map((result) => Number(result.frame.builtList)).join(',')}, cursor ` +
    `0x${runner.state.descriptor.cursor.toString(16)}, 2D chip state ` +
    `${chipBefore === chipAfter ? 'unchanged' : 'CHANGED'}`,
);
console.log(`  list head on the real bus: ${hex(endToEnd)}`);
console.log(
  `cadence: ${FRAME_MICROSECONDS} us = ${FRAME_HZ.toFixed(4)} Hz (${LINES_PER_FRAME} lines at ` +
    `${VOODOO_SCREEN.lineHz} Hz from frame 514, ${CLOCKS_PER_FRAME} pixel clocks, 644 total); ` +
    `probe99 measured ${measuredPeriodUs} us over ${spanFrames} frames, stamps ${stampsOk ? 'exact' : 'OFF'}, ` +
    `counter ${countersOk ? 'one increment per frame' : 'MISMATCH'}`,
);
console.log(
  `clock: nothing at ${FRAME_MICROSECONDS - 1} us, one delivery at ${onTime[0]?.atUs} us, ` +
    `${batch.length} in a ${2 * FRAME_MICROSECONDS + 5000} us jump, 200 frames with no drift ` +
    `(${longRun.delivered} deliveries, next at ${longRun.nextVblankUs})`,
);
console.log(
  `runner cadence: half a frame -> ${halfFrame.frames.length} deliveries, one frame -> ` +
    `${oneFrame.frames.length} (frame ${oneFrame.frames[0]?.index}, built ${oneFrame.frames[0]?.frame.builtList}), ` +
    `three more -> ${threeFrames.frames.length}, counter now ${cadenceGlobal.read32(FRAME.counter)}`,
);
console.log(
  `checks: dispatch=${dispatchOk} flagClear=${noFlagOk} measuredFrame=${measuredOk} parity=${parityMatch} ` +
    `handshake=${handshakeOk} channel=${channelOk} endToEnd=${endToEndOk} ` +
    `timing=${timingOk} clock=${clockPrecise} runnerCadence=${cadenceOk}`,
);

// 12. The game's list work after 0x8000202C (§44). Frame 1500's list is machine evidence: 0x36DE
// bytes, 7023 halfwords, nine objects whose headers the port's writer must reproduce. The queue's
// phase machine is driven with the states probe102 measured: global+0x18 = 0 then 1, one submit ever.
const {
  listObjects, writeObjectHeader, queuePhase, queueFrame, submitListObject, pushObjectWords,
  matrixRuns, writeMatrixRecord, vertexRuns, writeVertexRecord, spanRuns, writeSpanRecord, spanTail, spanR9,
  spanR9Index, k037122Dispatch, LIST_BYTES_AT_1500,
} = await import('../port/src/game-list.js');
const fixtureText = readFileSync(new URL('./fixtures/list-1500.txt', import.meta.url), 'utf8');
const hexWords = fixtureText
  .split(/\r?\n/)
  .filter((line) => /^[0-9A-F]{4}$/.test(line))
  .map((line) => parseInt(line, 16));
const declaredLength = parseInt(/0x([0-9A-Fa-f]+) bytes/.exec(fixtureText)[1], 16);
// The later frames' lists, each from a probe's `FULL(<len>)` line: 1800 from probe102 in
// tools/mame0289/run102.log, 2100 and 2400 from probe115 in run115.log (§56). Every one of them goes
// through `recordReport`, so the record shapes and the tail lookup are never fitted to one frame.
function loadListFixture(frame) {
  const text = readFileSync(new URL(`./fixtures/list-${frame}.txt`, import.meta.url), 'utf8');
  const halfwords = text
    .split(/\r?\n/)
    .filter((line) => /^[0-9A-F]{4}$/.test(line))
    .map((line) => parseInt(line, 16));
  const declared = parseInt(/0x([0-9A-Fa-f]+) bytes/.exec(text)[1], 16);
  return { halfwords, declared, ok: halfwords.length * 2 === declared };
}
// The counts are what the frames themselves hold, measured per frame in §56; `extra` is how many
// `0026` halfwords start mid-record. A wrong count is a failed check, not a moved goalpost.
const laterFrames = [
  { frame: 1800, bytes: 0x368e, windows: 153, extra: 1, filled: 151, commands: 9 },
  { frame: 2100, bytes: 0x1ab2, windows: 20, extra: 1, filled: 18, commands: 9 },
  { frame: 2400, bytes: 0x24ca, windows: 15, extra: 0, filled: 14, commands: 1 },
].map((expect) => {
  const fixture = loadListFixture(expect.frame);
  return { ...expect, ...fixture, fixtureOk: fixture.ok && fixture.declared === expect.bytes };
});
const words1800 = laterFrames[0].halfwords;
const objects = listObjects(hexWords);
const comparedBytes = objects.length * 14;
let headersMatch = objects.length === 9;
for (const object of objects) {
  const writes = [];
  writeObjectHeader({ write16() {} }, writes, object.offset, object.pair);
  const expected = hexWords.slice(object.offset / 2, object.offset / 2 + 7);
  const actual = writes.map((write) => write.value);
  if (actual.length !== expected.length || actual.some((value, i) => value !== expected[i])) {
    headersMatch = false;
    break;
  }
}
const listFixtureOk =
  hexWords.length * 2 === declaredLength &&
  declaredLength === LIST_BYTES_AT_1500 &&
  objects.length === 9 &&
  comparedBytes > 32 &&
  headersMatch;
const phase0 = queuePhase({ g18: 0 });
const phase1 = queuePhase({ g18: 1 });
const afterSubmit = phase0.action === 'submit' && phase0.next.g18 === 1;
const queueOk =
  phase0.at === '0x8008917c' &&
  afterSubmit &&
  queuePhase({ g18: 1 }).at === '0x80089194' &&
  queuePhase({ g18: -1 }).action === 'return' &&
  queuePhase({ g18: 2 }).action === 'return' &&
  queueFrame({ g2c: 0 }).next === '0x8008907c' &&
  queueFrame({ g2c: 1 }).next === '0x800893fc' &&
  queueFrame({ g2c: 3 }).next === '0x8005073c' &&
  queueFrame({ g2c: 2 }).next === '0x800890e0';
// The one place frame 1500's list carries the `000C` object prologue: nine halfwords the port's
// `submitListObject` must reproduce. This is list content the game wrote, not the frame's header.
const objectAt = hexWords.findIndex((_, i) => hexWords[i] === 0x000c && hexWords[i + 1] === 0x0003);
const objectWrites = [];
submitListObject(objectWrites, objectAt * 2);
const objectExpected = hexWords.slice(objectAt, objectAt + 8);
const listObjectOk =
  objectAt === 0x35dc / 2 &&
  objectWrites.length === 8 &&
  objectWrites.every((write, i) => write.value === objectExpected[i]);
// The jump table's one self-contained handler: 0x100 words at 0x74039000 + index*1024.
const dma = pushObjectWords(new Uint32Array(0x30));
const dmaOk = dma.base === 0x74039000 && dma.count === 0x100 && dma.words.length === 0x100 && dma.first === 0;
// The 000B/0023 matrix/colour runs: the port writes the two opcodes and the constant pair, and the
// light comes from the machine, so every run in the dump can be compared halfword for halfword.
const runs = matrixRuns(hexWords);
let matricesMatch = runs.length > 0;
for (const run of runs) {
  const writes = [];
  writeMatrixRecord(writes, run.offset, run.halfwords);
  const actual = writes.map((write) => write.value);
  if (actual.length !== 8 || actual.some((value, i) => value !== run.halfwords[i])) {
    matricesMatch = false;
    break;
  }
}
const matricesOk = matricesMatch && runs.length >= 1;
const listContentBytes = comparedBytes + 16 + runs.length * 16;
// The 0018 vertex records (three pairs, each stored twice, ending 0027) and the 0026/0056 pair.
const vertices = vertexRuns(hexWords);
let vertexMatch = vertices.length > 0;
for (const run of vertices) {
  const writes = [];
  writeVertexRecord(writes, run.offset, run.values);
  const actual = writes.map((write) => write.value);
  const expected = hexWords.slice(run.offset / 2, run.offset / 2 + 8);
  if (actual.length !== 8 || actual.some((value, i) => value !== expected[i])) {
    vertexMatch = false;
    break;
  }
}
// The `0026`/`0056` record checks, run over any frame's list so two frames cover them: the `r9`
// relation, the 20 bytes each record writes, the `0026` window accounting, and the `spanTail` lookup
// driven from the frame's own tails (§53). Every frame fixture goes through this.
function recordReport(halfwords) {
  const spans = spanRuns(halfwords);
  // A record is a header (7 halfwords) + optional `0037 <w0> <w1>` + optional `0056 <tail> 003F`.
  const filled = spans.filter((run) => run.tail !== null);
  const commands = spans.filter((run) => run.command !== null);
  let match = spans.length > 0;
  let coarse = 0;
  for (const run of spans) {
    // r9 is `0x10000 - k` (`addic r25,r31,-0x4000`), and across both frames every k is a multiple of
    // 0x1000, so every r9 is a multiple of 0x1000 - that is the invariant. Where k is also a multiple
    // of 0x4000 the coarse `spanR9(index)` formula must reproduce it exactly; frame 1500's own
    // 0x7000/0x6000/0x5000 (k = 0x9000/0xA000/0xB000) are why the coarse formula cannot be the rule.
    const k = (0x10000 - (run.r9 & 0xffff)) & 0xffff;
    if (k % 0x1000 !== 0) {
      match = false;
      break;
    }
    if (k % 0x4000 === 0) {
      coarse += 1;
      if (spanR9(((k >> 14) - 1) & 3) !== run.r9) {
        match = false;
        break;
      }
    }
    const writes = [];
    writeSpanRecord(writes, run.offset, run);
    const actual = writes.map((write) => write.value);
    const expected = halfwords.slice(run.offset / 2, run.offset / 2 + run.bytes / 2);
    if (actual.length !== run.bytes / 2 || actual.some((value, i) => value !== expected[i])) {
      match = false;
      break;
    }
  }
  // The tail lookup (`spanTail`, 0x8004B4EC): the table's address and the per-record byte are stack
  // values nothing captured, but the frame carries the tails the machine's own `lhax` produced, so
  // the ported lookup is driven from those records (see §53). Frame 1800's eight `0037` records carry
  // `0056 <tail> 003F` too, so they go through the same table (§55).
  const tailValues = filled.map((run) => run.tail);
  const distinctTails = [...new Set(tailValues)];
  const tailTable = new Uint8Array(256 * 6);
  for (let byte = 0; byte < 256; byte += 1) {
    const value = distinctTails[byte % distinctTails.length] & 0xffff;
    tailTable[byte * 6] = value >> 8;
    tailTable[byte * 6 + 1] = value & 0xff;
  }
  let tailOk = distinctTails.length > 0 && distinctTails.length <= 256;
  for (let byte = 0; byte < 256 && tailOk; byte += 1) {
    const expected = distinctTails[byte % distinctTails.length] & 0xffff;
    if ((spanTail(tailTable, byte) & 0xffff) !== expected) tailOk = false;
    // every tail these two frames produced has bit 15 clear, so a negative result is a wrong lookup
    if (spanTail(tailTable, byte) < 0) tailOk = false;
  }
  let tailRecords = 0;
  for (const run of filled) {
    if (!tailOk) break;
    const writes = [];
    writeSpanRecord(writes, run.offset, { ...run, tail: spanTail(tailTable, distinctTails.indexOf(run.tail)) });
    const expected = halfwords.slice(run.offset / 2, run.offset / 2 + run.bytes / 2);
    if (writes.length !== run.bytes / 2 || writes.some((write, i) => write.value !== expected[i])) tailOk = false;
    tailRecords += 1;
  }
  // No tail in either frame has bit 15 set, so `extsh`'s negative branch is asserted from the
  // disassembly rather than measured: 0x8000 -> -0x8000, 0xFFFF -> -1, and `& 0xffff` restores both.
  const signTable = new Uint8Array(12);
  signTable.set([0x80, 0x00], 0);
  signTable.set([0xff, 0xff], 6);
  const signOk =
    spanTail(signTable, 0) === -0x8000 &&
    spanTail(signTable, 1) === -1 &&
    (spanTail(signTable, 1) & 0xffff) === 0xffff;
  tailOk = tailOk && signOk && tailRecords === filled.length;
  // The `0037` operands, measured rather than assumed (§55): every one in either frame is one of the
  // three words below, and at least one command equals a fill record with no command at all, so the
  // pair is not a function of (r30, r9, tail) and cannot be derived from the list.
  const MEASURED_WORDS = [0x00000000, 0xff000000, 0xffc0c0c0];
  const pairOk = commands.length > 0 && commands.every((run) =>
    MEASURED_WORDS.includes((((run.command[0] << 16) | run.command[1])) >>> 0));
  const twins = commands.filter((run) =>
    filled.some((other) => other.command === null && other.r30 === run.r30 && other.r9 === run.r9 && other.tail === run.tail)).length;
  // Every halfword that says 0x0026 is either the head of one of these records or a value inside
  // another one: frame 1500 has 143 windows = 139 shape A + 1 shape C + 3 mid-record, frame 1800
  // has 153 = 143 + 9 + 1.
  const windows = halfwords.reduce((n, value) => n + (value === 0x0026 ? 1 : 0), 0);
  return {
    match, coarse, filled, commands, windows, extra: windows - spans.length, spanCount: spans.length,
    tailOk, distinctTails, tailRecords, pairOk, twins,
  };
}
const frame1500 = recordReport(hexWords);
const frame1800 = recordReport(words1800);
for (const entry of laterFrames) entry.report = entry.frame === 1800 ? frame1800 : recordReport(entry.halfwords);
const laterOk = laterFrames.every((entry) =>
  entry.fixtureOk &&
  entry.report.match &&
  entry.report.windows === entry.windows &&
  entry.report.extra === entry.extra &&
  entry.report.filled.length === entry.filled &&
  entry.report.commands.length === entry.commands &&
  entry.report.tailOk &&
  entry.report.pairOk);
// §56: the two rules that fit frame 1800's eight pairs, tested on the frames captured to choose
// between them. The vertex value is the fifth halfword of the `0018` record emitted just before each
// `0026` header - the field the threshold rule read at frame 1800.
function vertexValue(halfwords, offset) {
  const i = offset / 2;
  for (let j = i - 1; j >= Math.max(0, i - 0x20); j -= 1) {
    if (halfwords[j] === 0x0018 && halfwords[j + 7] === 0x0027) {
      const value = halfwords[j + 4];
      return value & 0x8000 ? value - 0x10000 : value;
    }
  }
  return null;
}
const pairFrames = [[1800, words1800], [2100, laterFrames[1].halfwords]].map(([frame, words]) => {
  const runs = spanRuns(words).filter((run) =>
    run.command !== null && (run.command[0] !== 0 || run.command[1] !== 0));
  const records = runs.map((run) => ({
    pair: run.command.map((half) => half.toString(16).toUpperCase().padStart(4, '0')).join(''),
    vertex: vertexValue(words, run.offset),
  }));
  const alternates = records.every((record, i) => i === 0 || record.pair !== records[i - 1].pair);
  return { frame, records, alternates };
});
const [pair1800, pair2100] = pairFrames;
const PAIR_FF00 = 'FF000000';
const PAIR_FFC0 = 'FFC0C0C0';
const vertexOf = (frame, pair) => frame.records.filter((r) => r.pair === pair).map((r) => r.vertex);
const thresholdFrame1800 =
  Math.max(...vertexOf(pair1800, PAIR_FFC0)) < Math.min(...vertexOf(pair1800, PAIR_FF00));
const thresholdBoth =
  Math.max(...pairFrames.flatMap((f) => vertexOf(f, PAIR_FFC0))) <
  Math.min(...pairFrames.flatMap((f) => vertexOf(f, PAIR_FF00)));
// The `0037` also appears outside a span record: after an object's `003E` block and before its `0018`
// vertex record (frame 2100 `+0x168C`, frame 2400 `+0x2174`). The 20 halfwords in front of each site
// are the same object block, and the pairs differ, so an object does not fix the pair either.
const leaderSite = (words, offset) => ({
  pair: words
    .slice(offset / 2, offset / 2 + 3)
    .map((half) => half.toString(16).toUpperCase().padStart(4, '0'))
    .join(''),
  block: words.slice(offset / 2 - 0x14, offset / 2).join(','),
});
const leader2100 = leaderSite(laterFrames[1].halfwords, 0x168c);
const leader2400 = leaderSite(laterFrames[2].halfwords, 0x2174);
const leaderPair =
  leader2100.pair === '0037FF000000' &&
  leader2400.pair === '0037FFC0C0C0' &&
  leader2100.block === leader2400.block;
const pairRule =
  pair1800.alternates &&
  pair2100.alternates &&
  pair1800.records[0].pair !== pair2100.records[0].pair &&
  thresholdFrame1800 &&
  !thresholdBoth &&
  leaderPair;
const pairRuleText =
  `alt1800=${pair1800.alternates} alt2100=${pair2100.alternates} ` +
  `phase=${pair1800.records[0].pair}/${pair2100.records[0].pair} ` +
  `threshold1800=${thresholdFrame1800} both=${thresholdBoth} ` +
  `leader=${leader2100.pair.slice(4)}/${leader2400.pair.slice(4)}`;
  // The `0037` command's operands are required, not defaulted: a malformed pair must throw rather
  // than quietly write `0000 0000`, which is the constant frame 1500 alone would have accepted (§54).
  let afterRequired = false;
  try {
    writeSpanRecord([], 0, { ...frame1800.commands[0], command: [0xff00] });
  } catch (error) {
    afterRequired = error instanceof TypeError;
  }
const dispatcher = k037122Dispatch(0x01000000);
const recordsOk =
  vertexMatch &&
  frame1500.match && frame1500.extra === 3 && frame1500.commands.length === 1 &&
  frame1500.filled.length === 139 && frame1500.tailOk && frame1500.pairOk &&
  laterOk && frame1800.twins >= 1 && pairRule &&
  afterRequired && dispatcher.next === '0x80051fd8' && k037122Dispatch(0x1234).next === null;
const laterSpans = laterFrames
  .map((entry) => `spans${entry.frame}=${entry.report.match}(fill${entry.report.filled.length}/` +
    `cmd${entry.report.commands.length} of ${entry.report.windows}+${entry.report.extra}, ` +
    `pair=${entry.report.pairOk})`)
  .join(' ');
const laterTails = laterFrames
  .map((entry) => `tail${entry.frame}=${entry.report.tailOk}(` +
    `${entry.report.distinctTails.length} tails/${entry.report.tailRecords} records)`)
  .join(' ');
const recordBytes =
  vertices.length * 16 + frame1500.spanCount * 20 + runs.length * 16 + 16 + comparedBytes;
const gameListOk = listFixtureOk && queueOk && listObjectOk && dmaOk && matricesOk && recordsOk;
console.log(
  `game list: list=${listFixtureOk} bytes=${hexWords.length * 2}/${declaredLength}/${LIST_BYTES_AT_1500} ` +
    `objects=${objects.length} match=${headersMatch} compared=${comparedBytes} queue=${queueOk} ` +
    `object000C=${listObjectOk}@+0x${objectAt.toString(16).toUpperCase()} dma=${dmaOk} ` +
    `matrices=${matricesOk}(${runs.length} runs) vertices=${vertexMatch}(${vertices.length}) ` +
    `spans=${frame1500.match}(fill${frame1500.filled.length}/cmd${frame1500.commands.length} of ${frame1500.windows}, ` +
    `r9 coarse ${frame1500.coarse}/${frame1500.spanCount}) ` +
    `${laterSpans} r9coarse${frame1800.coarse}/${frame1800.spanCount} twins=${frame1800.twins} ` +
    `pairRule=${pairRule}(${pairRuleText}) ` +
    `records=${recordsOk} ` +
    `tail=${frame1500.tailOk}(${frame1500.distinctTails.length} tails/${frame1500.tailRecords} records, sign=semantics) ` +
    `${laterTails} ` +
    `content=${recordBytes} bytes`,
);
if (!queueOk) {
  console.log('queue detail:', JSON.stringify({ phase0, phase1, afterSubmit }));
}

// 13. §57: the pass the four frames' records actually come from - the 105-segment loop at
// 0x80086F7C and the three `0037` writers it calls. Per frame: how many blocks the list holds, how
// many carry the texture record, how many carry the command. Those counts are the frames' own and
// are asserted, so a block model that drifts by one halfword stops matching the list length.
const {
  spanBlocks, writeSpanBlock, spanOperands, spanCommandValue, spanCommand, spanCommandCache,
  spanTail16, objectSlotTable, objectSlotByte, objectSlotHeader, OBJECT_SLOT_COUNT,
  spanVertex, spanTexture, segmentRingRecord, segmentRingCursor, segmentRingFree,
  readObjectRecord, objectRecordBytes, writeObjectRecord, textureAngleIndex, textureAngles,
  OBJECT_RECORD_BYTES, OBJECT_RECORD_WORDS, OBJECT_RECORD_BASE,
  segmentUpdateStep, SEGMENT_SLOT_STRIDE, SEGMENT_SLOT_COUNT,
  descriptorPass, inputBoardBytes, DESCRIPTOR_COUNT, DESCRIPTOR_STRIDE, DESCRIPTOR_BASE_DELTA,
  DESCRIPTOR_HANDLER_TABLE,
} = await import('../port/src/game-list.js');
const blockFrames = [
  { frame: 1500, halfwords: hexWords, blocks: 139, textured: 128, commands: 0 },
  { frame: 1800, halfwords: words1800, blocks: 151, textured: 128, commands: 8 },
  { frame: 2100, halfwords: laterFrames[1].halfwords, blocks: 18, textured: 0, commands: 8 },
  { frame: 2400, halfwords: laterFrames[2].halfwords, blocks: 14, textured: 0, commands: 0 },
].map((entry) => {
  const found = spanBlocks(entry.halfwords);
  let rebuiltBytes = 0;
  let rebuiltOk = found.length > 0;
  for (const block of found) {
    const writes = [];
    const result = writeSpanBlock(writes, block.offset, block);
    const expected = entry.halfwords.slice(block.offset / 2, block.offset / 2 + result.bytes / 2);
    if (
      result.bytes !== block.bytes ||
      writes.length !== expected.length ||
      writes.some((write, i) => write.value !== expected[i])
    ) {
      rebuiltOk = false;
      break;
    }
    rebuiltBytes += result.bytes;
  }
  const textured = found.filter((block) => block.texture !== null).length;
  const commands = found.filter((block) => block.command !== null);
  const values = commands.map((block) => ((block.command[0] << 16) | block.command[1]) >>> 0);
  return {
    ...entry,
    found,
    textured,
    commands: commands.length,
    values,
    rebuiltOk,
    rebuiltBytes,
    countOk:
      found.length === entry.blocks &&
      textured === entry.textured &&
      commands.length === entry.commands &&
      rebuiltOk,
    // 0x800123F4: one table entry plus a 24-bit addend; 0x80012410 never lets two neighbours
    // carry the same value.
    baseOk: values.every(
      (value) => (value >>> 24) === 0xff && spanCommandValue(0xff000000, value & 0xffffff) === value,
    ),
    offsets: values.map((value) => value & 0xffffff),
    neighboursDiffer: values.every((value, i) => i === 0 || value !== values[i - 1]),
    slotConstants: found.filter((block) => block.tile === 0x0000c000).length,
  };
});
const blockBytes = blockFrames.reduce((sum, entry) => sum + entry.rebuiltBytes, 0);
const measuredOffsets = [...new Set(blockFrames.flatMap((entry) => entry.offsets))].sort((a, b) => a - b);
const offsetsOk = measuredOffsets.length > 0 && measuredOffsets.every((offset) => offset === 0 || offset === 0xc0c0c0);
// The cache at [r2+0x3C]+0x400, on a synthetic run: the same value twice writes one command.
const commandCache = spanCommandCache();
const firstCommand = spanCommand(0xff000000, 0, commandCache);
const repeated = spanCommand(0xff000000, 0, commandCache);
const moved = spanCommand(0xff000000, 0xc0c0c0, commandCache);
const cacheOk =
  firstCommand.suppressed === false &&
  firstCommand.operands[0] === 0xff00 && firstCommand.operands[1] === 0x0000 &&
  repeated.suppressed === true && repeated.operands === null &&
  moved.suppressed === false &&
  moved.operands[0] === 0xffc0 && moved.operands[1] === 0xc0c0 &&
  spanOperands(0xffc0c0c0).join(',') === [0xffc0, 0xc0c0].join(',');
// The fill's tail (0x80012438): an unsigned 16-bit read at stride 2, indexed by the segment's low
// four bits, driven from each frame's own tails. A stride-6 table (spanTail's layout) reads other
// bytes, so the two chains cannot be mistaken for each other.
const tailValues = [...new Set(blockFrames.flatMap((entry) => entry.found.map((block) => block.tail)))];
const tailTable16 = new Uint8Array(32);
for (let field = 0; field < 16; field += 1) {
  const value = tailValues[field % tailValues.length] & 0xffff;
  tailTable16[field * 2] = value >> 8;
  tailTable16[field * 2 + 1] = value & 0xff;
}
const tail16Ok =
  tailValues.length > 0 &&
  tailValues.length <= 16 * blockFrames.length &&
  tailValues.every((tail) => tail < 0x8000) &&
  Array.from({ length: 16 }, (_, field) => spanTail16(tailTable16, field)).every(
    (value, field) => value === (tailValues[field % tailValues.length] & 0xffff),
  );
const strideTable = new Uint8Array(256 * 6);
for (let slot = 0; slot < 256; slot += 1) {
  strideTable[slot * 6] = slot;
  strideTable[slot * 6 + 1] = 0;
}
const strideOk =
  spanTail16(strideTable, 1) === 0 &&
  ((strideTable[6] << 8) | strideTable[7]) === 0x0100 &&
  spanTail16(strideTable, 1) !== ((strideTable[6] << 8) | strideTable[7]);
// The 42-slot pass at 0x8004AF54: its header operands are the two constants its own code loads, a
// slot's `+0x40` byte is that slot's index, and its table walk is the machine's magic divides.
const mulhw = (a, b) => Math.floor((a * b) / 0x100000000);
const slotHeader = objectSlotHeader();
const magicIndexOk = Array.from(
  { length: OBJECT_SLOT_COUNT },
  (_, index) => (mulhw(index * 0x0fff, 0x30c30c31) >> 3) === Math.trunc((index * 0x0fff) / 42),
).every(Boolean);
const magicThirdOk = Array.from(
  { length: 0x10000 },
  (_, i) => ((mulhw(i - 0x8000, 0x55555556) + (i - 0x8000 < 0 ? 1 : 0)) | 0) === Math.trunc((i - 0x8000) / 3),
).every(Boolean);
// synthetic tables: the shape of the walk, not the game's data (nothing captured `r15`'s tables)
const slotTableA = new Int16Array(0x2000).map((_, i) => ((i * 37) % 0x4000) - 0x2000);
const slotTableB = new Int16Array(0x2000).map((_, i) => ((i * 53) % 0x4000) - 0x2000);
const slotState = { r26: 0x0123, r27: 0x0456, r30: -0x0032 };
const slots = objectSlotTable(slotState, slotTableA, slotTableB);
const slotOk =
  slots.length === OBJECT_SLOT_COUNT &&
  slots.every(
    (slot, index) =>
      slot.index === index &&
      slot.byte === objectSlotByte(index) &&
      slot.byte === index &&
      slot.depth === Math.abs(slot.z) &&
      slot.x >= -0x8000 && slot.x <= 0x7fff &&
      slot.y >= -0x8000 && slot.y <= 0x7fff,
  );
const slotConstants = blockFrames.map((entry) => entry.slotConstants);
const segmentOk =
  blockFrames.every((entry) => entry.countOk && entry.baseOk && entry.neighboursDiffer) &&
  offsetsOk && cacheOk && tail16Ok && strideOk && magicIndexOk && magicThirdOk && slotOk &&
  slotHeader.hi === 0 && slotHeader.lo === 0xc000 &&
  slots.length === OBJECT_SLOT_COUNT;
console.log(
  `segment blocks: ${blockFrames
    .map((entry) => `${entry.frame}=${entry.found.length}(tex${entry.textured}/cmd${entry.commands})`)
    .join(' ')} rebuilt=${blockBytes} bytes ` +
    `offsets=${measuredOffsets.map((offset) => `0x${offset.toString(16)}`).join('/')} ` +
    `baseOk=${blockFrames.every((entry) => entry.baseOk)} ` +
    `neighboursDiffer=${blockFrames.every((entry) => entry.neighboursDiffer)} ` +
    `cache=${cacheOk} tail16=${tail16Ok}(${tailValues.length} tails) stride=${strideOk} ` +
    `slot=${slotOk} magic=${magicIndexOk && magicThirdOk} ` +
    `slotHeader=${slotHeader.hi}/0x${slotHeader.lo.toString(16)} ` +
    `slotConstantBlocks=${slotConstants.join('/')} segment=${segmentOk}`,
);

// 14. §58: where the twelve halfwords come from. The six vertex halfwords are the hi/lo split of
// the segment record's +0x2C/+0x30/+0x34 (0x80087000-0x8008703C copies them straight through, no
// shift between); the six texture halfwords of a `0021` record are three Q15 (sin, cos) pairs,
// sine from table+0x800 and cosine from table+0 (0x8002FB54, 0x8002FB60). The blocks are rebuilt
// from three numbers plus a texture triple and must land on the same bytes §13 produced.
const derivedFrames = blockFrames.map((entry) => {
  let bytes = 0;
  let frameOk = entry.found.length > 0;
  for (const block of entry.found) {
    const [x, y, z] = [0, 2, 4].map((i) => ((block.vertex[i] << 16) | block.vertex[i + 1]) >>> 0);
    const writes = [];
    const result = writeSpanBlock(writes, block.offset, { ...block, vertex: undefined, x, y, z });
    const expected = entry.halfwords.slice(block.offset / 2, block.offset / 2 + result.bytes / 2);
    if (
      spanVertex(x, y, z).join(',') !== block.vertex.join(',') ||
      result.bytes !== block.bytes ||
      writes.length !== expected.length ||
      writes.some((write, i) => write.value !== expected[i])
    ) {
      frameOk = false;
      break;
    }
    bytes += result.bytes;
  }
  return { ok: frameOk, bytes };
});
const derivedOk = derivedFrames.every((entry) => entry.ok);
const derivedBytes = derivedFrames.reduce((sum, entry) => sum + entry.bytes, 0);
// Every `0021` record in the four frames is three (sin, cos) pairs: sin^2 + cos^2 = 2^30 to within
// 2^16, a Q15 unit vector. Six arbitrary halfwords do not have that property 768 times over.
const textureRecords = blockFrames.flatMap((entry) =>
  entry.found.filter((block) => block.texture !== null).map((block) => block.texture),
);
let texturePairs = 0;
let texturePairsOk = 0;
let textureWorst = 0;
for (const words of textureRecords) {
  for (let i = 0; i < 6; i += 2) {
    const sin = (words[i] << 16) >> 16;
    const cos = (words[i + 1] << 16) >> 16;
    const error = Math.abs(sin * sin + cos * cos - 0x40000000);
    texturePairs += 1;
    if (error <= 0x10000) texturePairsOk += 1;
    textureWorst = Math.max(textureWorst, error);
  }
}
const textureOk = texturePairs > 0 && texturePairsOk === texturePairs;
// The two reads the helper does: `lha 0x0800(table + at)` first, `lhax(table + at)` second, with
// `at = (angle << 1) & 0x1FFE`. A synthetic table pins those offsets and that order; the game's
// table is RAM at [r2+0x38], so nothing captured its contents (`probe` only has to be non-periodic).
const q15 = new Uint8Array(0x3000);
const probe = (index) => ((index * 37) % 32768) - 16384;
for (let index = 0; index < 0x3000 / 2; index += 1) {
  const value = probe(index);
  q15[index * 2] = (value >> 8) & 0xff;
  q15[index * 2 + 1] = value & 0xff;
}
const textureTableOk = [0, 1, 100, 511, 1023, 0x1abc].every((angle) => {
  const halves = spanTexture(q15, [angle, angle + 7, angle + 33]);
  const expected = [];
  for (const value of [angle, angle + 7, angle + 33]) {
    const index = (((value & 0xffff) << 1) & 0x1ffe) / 2;
    expected.push(probe(index + 0x400), probe(index));
  }
  return halves.join(',') === expected.join(',');
});
// The ring allocator's shape (`0x80077F10`): three lanes, +0x23 on the height, 0x28 stride, and a
// cursor that resets before it reaches 0x0F.
const ring = segmentRingRecord({ lane: 3, dx: 0x120, dz: 0x0e0, ox: 0x1000, oz: 0x2000, yBase: 0x3400 });
const ringCursors = Array.from({ length: 15 * 4 }, (_, i) => segmentRingCursor(i));
const ringOk =
  SEGMENT_SLOT_STRIDE === 0x28 &&
  SEGMENT_SLOT_COUNT === 15 &&
  ring.x === 3 * 0x120 + 0x1000 &&
  ring.z === 3 * 0x0e0 + 0x2000 &&
  ring.y === 0x3400 + 0x23 &&
  ring.type === 2 && ring.field22 === 4 && ring.field28 === 0x8000 && ring.field3c === 3 &&
  ringCursors.every((value) => value >= 0 && value < 15) &&
  segmentRingCursor(13) === 14 && segmentRingCursor(14) === 0 && segmentRingCursor(0) === 1 &&
  segmentRingFree(0) === true && segmentRingFree(1) === false;
// The update pass (`0x800781C4`) for its two decoded cases: `+0x0C/0x10/0x14` take the velocity,
// the height only rises to the sample, `+0x08` is rebuilt from the counter, and the slot is
// released on a multiple of 0x20 / 0x08 past 6 / 0x0C.
const updateArgs = { x: 0x100, y: 0x200, z: 0x300, vx: 0x10, vy: 0x20, vz: 0x30 };
const type1 = segmentUpdateStep({ ...updateArgs, type: 1, counter: 3 }, 0x400);
const type2 = segmentUpdateStep({ ...updateArgs, type: 2, counter: 3 }, 0x400);
const type1Below = segmentUpdateStep({ ...updateArgs, type: 1, counter: 3 }, 0x100);
const updateOk =
  type1.proj === (((3 << 14) & 0xffffc000) + 0x10000) &&
  type2.proj === ((((3 << 12) & 0xfffff000) + 0x10000 - 0x8000) | 0) &&
  type1.x === 0x110 && type1.z === 0x330 &&
  type1.y === 0x400 && type1Below.y === 0x220 &&
  type1.counter === 4 && type2.counter === 4 &&
  segmentUpdateStep({ ...updateArgs, type: 1, counter: 0x0c }, 0).counter === 8 &&
  segmentUpdateStep({ ...updateArgs, type: 2, counter: 0x20 }, 0).counter === 0x0f &&
  segmentUpdateStep({ ...updateArgs, type: 1, counter: 0x1f }, 0).release === true &&
  segmentUpdateStep({ ...updateArgs, type: 1, counter: 0x1e }, 0).release === false &&
  segmentUpdateStep({ ...updateArgs, type: 2, counter: 0x17 }, 0).release === true &&
  segmentUpdateStep({ ...updateArgs, type: 5, counter: 1 }, 0) === null;
const fieldOk = derivedOk && textureOk && textureTableOk && ringOk && updateOk;
console.log(
  `span fields: derived=${derivedOk}(${derivedBytes} bytes) ` +
    `texture=${textureOk}(${texturePairsOk}/${texturePairs} pairs, worst=${textureWorst}) ` +
    `table=${textureTableOk} ring=${ringOk} update=${updateOk} field=${fieldOk}`,
);

// 15. §59: the probe dump. probe117/118 dumped [r2+0x484] (segment table), [r2+0x488] (order table)
// and [r2+0x38] ((sin, cos) table) at frame 1500. The draw loop 0x80086F7C walks the order table,
// keeps the slots whose +0x1E flag is 1, drops those closer to [r2+0x34] than 0x30D40 and emits
// `0026 <tile> x3` per remaining slot. Running that here over the dump reproduces the fixture's last
// eleven blocks exactly, in walk order - six vertex halfwords and the tile word.
const dump = (name) => new Uint8Array(readFileSync(new URL(`./mame0289/dumps/${name}`, import.meta.url)));
const segDump = dump('p117-1499-seg.bin');
const orderDump = dump('p117-1499-idx.bin');
const camDump = dump('p117-1499-cam.bin');
const sinDump = dump('p117-1500-sin.bin');
const word = (buf, at) => (buf[at] << 24 | buf[at + 1] << 16 | buf[at + 2] << 8 | buf[at + 3]) >>> 0;
const signedWord = (buf, at) => word(buf, at) | 0;
const half = (buf, at) => { const v = (buf[at] << 8) | buf[at + 1]; return v & 0x8000 ? v - 0x10000 : v; };
// probe117 logs the pointer first, then [pointer] and [pointer+8] - the two words the gate subtracts
const camX = signedWord(camDump, 4) >> 8;
const camZ = signedWord(camDump, 8) >> 8;
const dumpedSlots = [];
for (let n = 0; n < 0x69; n += 1) {
  const index = word(orderDump, 4 * n);
  const at = index * 0x28;
  if (at + 0x38 > segDump.length) continue;
  const flag = segDump[at + 0x1e] > 127 ? segDump[at + 0x1e] - 0x100 : segDump[at + 0x1e];
  if (flag !== 1) continue;
  const x = signedWord(segDump, at + 0x2c);
  const y = signedWord(segDump, at + 0x30);
  const z = signedWord(segDump, at + 0x34);
  const dx = x - camX;
  const dz = z - camZ;
  if (dx * dx + dz * dz < 0x30d40) continue;
  dumpedSlots.push({ index, x, y, z, tile: word(segDump, at + 0x28) });
}
const fixtureBlocks = blockFrames[0].found;
const tailBlocks = fixtureBlocks.slice(fixtureBlocks.length - dumpedSlots.length);
const slotMatches = dumpedSlots.map((slot, i) => {
  const block = tailBlocks[i];
  if (!block) return false;
  return (
    spanVertex(slot.x, slot.y, slot.z).join(',') === block.vertex.join(',') &&
    slot.tile === (block.tile >>> 0)
  );
});
const dumpedSlotsOk = dumpedSlots.length > 0 && slotMatches.every(Boolean);
// The six texture halfwords, against the dumped table: every pair in every textured record must be
// `(table+0x800, table)` at one offset. 384 of 384 in frame 1500's list.
let pairTotal = 0;
let pairFound = 0;
for (const entry of blockFrames) {
  for (const block of entry.found) {
    if (block.texture === null) continue;
    for (let k = 0; k < 6; k += 2) {
      pairTotal += 1;
      let hit = false;
      for (let at = 0; at + 0x801 < sinDump.length && !hit; at += 2) {
        if (half(sinDump, at) === ((block.texture[k + 1] << 16) >> 16) &&
            half(sinDump, 0x800 + at) === ((block.texture[k] << 16) >> 16)) {
          hit = true;
        }
      }
      if (hit) pairFound += 1;
    }
  }
}
const dumpOk = dumpedSlotsOk && pairTotal > 0 && pairFound === pairTotal;
console.log(
  `probe dump: slots=${dumpedSlots.length} reproduced=${slotMatches.filter(Boolean).length}` +
    `/${dumpedSlots.length} of the fixture's last blocks (${fixtureBlocks.length} total) ` +
    `camera=${camX}/${camZ} texturePairs=${pairFound}/${pairTotal} dump=${dumpOk}`,
);

// 16. §60: the object side. probe119 dumped the six 0x30-byte descriptors at [r2+0x570] and the
// per-slot words at [r2+0x604]; neither holds a position (0/128 triples in a +/-0x2000 window).
// probe120 then scanned all 4 MB at frame 1500 and found the triples at 0x803E3FF4, stride 0x3C, and
// probe121 dumped that array. All 128 `0021` records sit at 0x803E3FF4 + i*0x3C: six position
// halfwords from +0x00/+0x04/+0x08 and six texture halfwords from the angles at +0x1A/+0x1E/+0x22.
const objDump = dump('p121-1500-obj.bin');
const objBase = 0x803e3c00;
const objFirst = 0x803e3ff4 - objBase;
const objRecords = blockFrames[0].found.filter((block) => block.texture !== null);
let objPosOk = 0;
let objTexOk = 0;
for (let i = 0; i < objRecords.length; i += 1) {
  const at = objFirst + i * 0x3c;
  const block = objRecords[i];
  const words = [word(objDump, at), word(objDump, at + 4), word(objDump, at + 8)];
  const halves = [(words[0] >>> 16) & 0xffff, words[0] & 0xffff,
    (words[1] >>> 16) & 0xffff, words[1] & 0xffff,
    (words[2] >>> 16) & 0xffff, words[2] & 0xffff];
  if (halves.join(',') === block.vertex.join(',')) objPosOk += 1;
  const angles = [half(objDump, at + 0x1a), half(objDump, at + 0x1e), half(objDump, at + 0x22)];
  const derived = spanTexture(sinDump, angles).map((v) => v & 0xffff);
  if (derived.join(',') === block.texture.join(',')) objTexOk += 1;
}
const objOk = objRecords.length > 0 && objPosOk === objRecords.length && objTexOk === objRecords.length;
console.log(
  `object dump: records=${objRecords.length} positions=${objPosOk}/${objRecords.length} ` +
    `texture=${objTexOk}/${objRecords.length} at=${(objBase + objFirst).toString(16)} stride=0x3c ` +
    `obj=${objOk}`,
);

// 18. §66: the record decoded, not built. No routine in the image produces this array (§65), so the
// port reads it: `readObjectRecord` takes a record apart and `objectRecordBytes` puts it back, which
// round-trips all five captures (four frames, 640 records) byte for byte. What is asserted beyond that
// are the relations measured across those frames - the position link to the frame's own list, the
// fixture's transcription, the one-triple subtraction at 1500 against 127 distinct at 1501, and the
// per-slot constancy of +0x34/+0x38 while every object moves.
const suppliedText = readFileSync(new URL('./fixtures/obj-1500-supplied.txt', import.meta.url), 'utf8');
const supplied = suppliedText
  .split(/\r?\n/)
  .filter((line) => /^\d{3} /.test(line))
  .map((line) => {
    const [index, flag, field34, scale] = line.trim().split(/\s+/);
    return { index: Number(index), flag: parseInt(flag, 16), field34: parseInt(field34, 16), scale: parseInt(scale, 16) };
  });
const objSecond = dump('p127-1500-obj.bin');
const objCaptures = [
  { label: '1500/p121', bytes: objDump },
  { label: '1500/p127', bytes: objSecond },
  { label: '1501', bytes: dump('p129-1501-obj.bin') },
  { label: '1502', bytes: dump('p130-1502-obj.bin') },
  { label: '1503', bytes: dump('p130-1503-obj.bin') },
  { label: '1530', bytes: dump('p129-1530-obj.bin') },
  { label: '1560', bytes: dump('p128-1560-obj.bin') },
];
let capturesAgree = objDump.length === objSecond.length ? 1 : -1;
if (capturesAgree === 1) {
  for (let k = 0; k < objDump.length; k += 1) {
    if (objDump[k] !== objSecond[k]) { capturesAgree = -1; break; }
  }
}
// decode -> encode has to return each capture's own bytes: every record of every capture
const decoded = objCaptures.map(({ bytes }) => {
  const records = [];
  for (let i = 0; i < objRecords.length; i += 1) {
    const at = objFirst + i * 0x3c;
    const record = readObjectRecord(bytes, at);
    const back = objectRecordBytes(record.words);
    let same = true;
    for (let k = 0; k < OBJECT_RECORD_BYTES; k += 1) {
      if (back[k] !== bytes[at + k]) { same = false; break; }
    }
    records.push(same ? record : null);
  }
  return records;
});
const rtTotal = objCaptures.length * objRecords.length;
const rtOk = decoded.reduce((n, records) => n + records.filter(Boolean).length, 0);
const baseRecords = decoded[0];
// the decoded position is the frame-1500 list's own six halves
let decPos = 0;
for (let i = 0; i < objRecords.length; i += 1) {
  if (!baseRecords[i]) continue;
  if (baseRecords[i].position.map((v) => v & 0xffff).join(',') ===
      objRecords[i].vertex.map((v) => v & 0xffff).join(',')) decPos += 1;
}
// the fixture says what frame 1500 holds - a statement about the table, not about the port
let fixtureOk = 0;
for (let i = 0; i < objRecords.length; i += 1) {
  const fields = supplied[i];
  if (baseRecords[i] && fields && baseRecords[i].flag === fields.flag &&
      baseRecords[i].field34 === fields.field34 && baseRecords[i].scale === fields.scale) fixtureOk += 1;
}
// the record's three angle values are the block's own texture angles at frame 1500 (as a set: the
// block's six halves imply the same three, rotated - §16 reads them at +0x1A/+0x1E/+0x22)
const angleIndex = textureAngleIndex(sinDump);
let angleSetOk = 0;
for (let i = 0; i < objRecords.length; i += 1) {
  const implied = textureAngles(angleIndex, objRecords[i].texture);
  if (!baseRecords[i] || implied === null) continue;
  const want = [...implied].sort((a, b) => a - b).join(',');
  const got = [...baseRecords[i].triples[0]].sort((a, b) => a - b).join(',');
  if (want === got) angleSetOk += 1;
}
// +0x34/+0x38 identical per slot across the four frames, while every object moves
let slot34 = 0;
let slot38 = 0;
let movedPos = 0;
for (let i = 0; i < objRecords.length; i += 1) {
  if (!baseRecords[i] || decoded.some((records) => !records[i])) continue;
  if (decoded.every((records) => records[i].field34 === baseRecords[i].field34)) slot34 += 1;
  if (decoded.every((records) => records[i].scale === baseRecords[i].scale)) slot38 += 1;
  if (decoded.slice(1).some((records) => records[i].position.join(',') !== baseRecords[i].position.join(','))) {
    movedPos += 1;
  }
}
// +0x24/+0x2C/+0x30 are zero in every record of every capture - the only words in the layout asserted
// as a fixed value rather than as a relation between frames
let zerosOk = 0;
for (const records of decoded) {
  for (const record of records) {
    if (record && record.zero24 === 0 && record.zero2C === 0 && record.zero30 === 0) zerosOk += 1;
  }
}
// the subtraction the record carries: one triple at 1500, already 127 distinct at 1501
const viewDeltas = decoded.map((records) => new Set(records
  .filter(Boolean)
  .map((record) => [0, 1, 2].map((k) => (record.words[k] | 0) - record.view[k]).join(','))).size);
const origin1500 = [0, 1, 2].map((k) => (baseRecords[0].words[k] | 0) - baseRecords[0].view[k]);
const originOk = viewDeltas[0] === 1 &&
  origin1500.join(',') === [0x4072b, 0x4e, 0x2bf00].join(',') &&
  viewDeltas.slice(2).every((n) => n === objRecords.length - 1);
// the writer emits the decoded words at the array's own addresses, against the second capture
const recordWrites = [];
const recordWrite = writeObjectRecord(recordWrites, 0, baseRecords[0].words);
const recordWriteOk =
  recordWrites.length === OBJECT_RECORD_WORDS &&
  recordWrite.bytes === OBJECT_RECORD_BYTES &&
  recordWrite.address === OBJECT_RECORD_BASE &&
  recordWrites.every((write, k) => write.width === 32 &&
    write.address === OBJECT_RECORD_BASE + 4 * k &&
    write.value === word(objSecond, objFirst + 4 * k));
const objRecOk =
  supplied.length === objRecords.length &&
  objRecords.length === 128 &&
  rtOk === rtTotal &&
  decPos === objRecords.length &&
  fixtureOk === objRecords.length &&
  angleSetOk === objRecords.length &&
  zerosOk === rtTotal &&
  slot34 === objRecords.length &&
  slot38 === objRecords.length &&
  movedPos === objRecords.length &&
  originOk &&
  capturesAgree === 1 &&
  recordWriteOk;
console.log(
  `object record: records=${objRecords.length} captures=${objCaptures.length} ` +
    `frames=${new Set(objCaptures.map((c) => c.label.split('/')[0])).size} ` +
    `roundtrip=${rtOk}/${rtTotal} positions=${decPos}/${objRecords.length} ` +
    `angles=set ${angleSetOk}/${objRecords.length} fixture=transcribed ${fixtureOk}/${objRecords.length} ` +
    `zeros=${zerosOk}/${rtTotal} ` +
    `slot34=${slot34}/${objRecords.length} slot38=${slot38}/${objRecords.length} ` +
    `moved=${movedPos}/${objRecords.length} ` +
    `origin=${origin1500.map((x) => x.toString(16)).join('/')} ` +
    `viewTriples=${viewDeltas.join('/')} write=${recordWriteOk} rec=${objRecOk}`,
);

// 17. §61: the two routines the frame function calls first, ported from the disassembly.
// `0x8004F994` walks the six descriptors at `[r2+0x570]`; the dump probe119 took is enough to run it
// and to resolve each active one's handler through `[r2+0x578] = 0x800AAC10` plus `0x8004E414`.
const ram = new Uint8Array(readFileSync(new URL('./mame0289/dumps/ram.bin', import.meta.url)));
const ramWord = (address) => word(ram, address - 0x80000000);
const ramHalf = (address) => half(ram, address - 0x80000000);
const handlerTable = [];
for (let i = 0; i < 0x15; i += 1) handlerTable.push(ramWord(DESCRIPTOR_HANDLER_TABLE + 4 * i));
const sixDump = dump('p119-1500-objrec.bin');
const sixRecords = [];
for (let i = 0; i < DESCRIPTOR_COUNT; i += 1) {
  // `lwzu r3,0x30(r29)` loads r29+0x30 before the first record, so record `i` is at
  // (0x30 * (i + 1)) in a buffer that starts at `[r2+0x570] - 0x0C`.
  const at = DESCRIPTOR_STRIDE * (i + 1);
  sixRecords.push({
    active: word(sixDump, at),
    counter: word(sixDump, at + 4),
    limit: word(sixDump, at + 8),
    type: word(sixDump, at + 0x14),
  });
}
const pass = descriptorPass(sixRecords, handlerTable);
const activeCount = pass.filter((entry) => entry.active).length;
const active = pass.find((entry) => entry.active) || null;
// the resolved address must be the stub whose second instruction is the documented `bl`
const stubHead = active ? ramWord(active.handler) : 0;
const stubCall = active ? ramWord(active.handler + 4) : 0;
const stubTarget = active
  ? (active.handler + 4 + ((((stubCall & 0x03fffffc) & 0x02000000
    ? (stubCall & 0x03fffffc) - 0x04000000
    : (stubCall & 0x03fffffc)) | 0))) >>> 0
  : 0;
// the type table's seven entries, straight from the image
const expectedHandlers = pass.map((entry) => entry.handler);
const dispatchOk2 =
  activeCount === 1 &&
  active.handler === 0x8004fa7c &&
  active.type === 3 &&
  active.counter === (sixRecords[4].counter + 1) >>> 0 &&
  stubHead === 0x387e0000 &&
  stubTarget === 0x8004eaec;
// `0x8000C704`: the selector, the 16-byte entry and both shift counts, from the probe119 dumps.
const o58 = dump('p119-1500-o58.bin');
const o60 = dump('p119-1500-o60.bin');
const selector = half(o58, 6);
const entryAt = selector * 16;
const entryShiftLow = entryAt + 4 < o60.length ? half(o60, entryAt + 4) : -1;
const entryShiftHigh = entryAt + 6 < o60.length ? half(o60, entryAt + 6) : -1;
const entryPointer = entryAt + 4 <= o60.length ? word(o60, entryAt) : 0;
// A flag byte whose low and high shifts disagree, so the two readings of the third term differ:
// 0x0C with shifts 0/2 gives lo = 0x0C and hi = 0x03, so the port's `(hi & 3) * 4` contributes
// 12 while the misreading `(lo & 3) * 4` would contribute 0 (index 0x24 against 0x18).
const boardFlag = 0x0c;
const boardProbe = { selector, entry: { shiftLow: entryShiftLow, shiftHigh: entryShiftHigh },
  flagByte: boardFlag, table64Word: 0x00012345 };
const board = inputBoardBytes(boardProbe);
const boardLo = (boardFlag >>> entryShiftLow) & 0xff;
const boardHi = (boardFlag >>> entryShiftHigh) & 0xff;
const misreadIndex = ((boardHi & 7) * 8) + ((boardLo & 3) * 4) + ((boardLo & 3) * 4);
const boardOk =
  selector >= 0 && entryAt + 16 <= o60.length &&
  entryShiftLow >= 0 && entryShiftLow < 32 && entryShiftHigh >= 0 && entryShiftHigh < 32 &&
  // the entry's first word is a pointer into the IO space (0x7D05xxxx), not into main RAM
  entryPointer >= 0x78000000 && entryPointer < 0x80400000 &&
  board.index === 0x24 && misreadIndex === 0x18 && board.index !== misreadIndex &&
  board.value === 0x02468a00 &&
  board.bytes[0] === 0x8a && board.bytes[1] === 0x00;
console.log(
  `object pass: active=${activeCount}/${DESCRIPTOR_COUNT} type=${active ? active.type : '-'} ` +
    `handler=${active ? '0x' + active.handler.toString(16) : '-'} bl=0x${stubTarget.toString(16)} ` +
    `counters=${sixRecords.map((r) => r.counter.toString(16)).join(',')} pass=${dispatchOk2}`,
);
console.log(
  `input board: selector=0x${(selector & 0xffff).toString(16)} entry=0x${entryPointer.toString(16)} ` +
    `shifts=${entryShiftLow}/${entryShiftHigh} flag=0x${boardFlag.toString(16)} ` +
    `index=0x${board.index.toString(16)}(misread 0x${misreadIndex.toString(16)}) ` +
    `bytes=${board.bytes.map((b) => b.toString(16).padStart(2, '0')).join('')} board=${boardOk}`,
);

const ok =
  dispatchOk && noFlagOk && measuredOk && parityMatch && handshakeOk && channelOk && endToEndOk &&
  timingOk && clockPrecise && cadenceOk && gameListOk && segmentOk && fieldOk && dumpOk && objOk &&
  dispatchOk2 && boardOk && objRecOk;
console.log(ok ? 'FRAME PATH MATCH' : 'FRAME PATH NOT A MATCH');
process.exit(ok ? 0 : 1);
