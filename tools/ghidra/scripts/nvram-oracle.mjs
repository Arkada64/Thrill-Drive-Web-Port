/**
 * Fidelity check for the settings/history port, against MAME rather than against our own notes.
 *
 * Oracle 1 - the NVRAM image the game wrote itself (`tools/mame0289/nvram/thrilldgkk/m48t58`).
 * `verifyTimekeeper` must return 0 against it. That checks the three checksum block offsets,
 * lengths and word positions in `timekeeper.js` against a real writer (`0x800469DC`), using data
 * no port code produced.
 *
 * Oracle 2 - the unpack against the work RAM the real boot left behind (`dumps/ram.bin`, or a
 * path given as argv[2]). The boot copies the 0x38-byte settings record out of NVRAM and unpacks
 * it into the global block (`[r2+4]`), so both the record and the unpacked bytes must be present
 * in a RAM dump taken *after* the boot finished. Both are located by content rather than by a
 * remembered address, so a wrong address cannot fake a pass.
 *
 * Note on the address: an earlier version of this check compared against 0x8007A120 on the
 * assumption that `[r2+4]` resolved there. It does not - that address holds program code in the
 * dump. Nothing in the port should hard-code the global block until a dump shows it.
 *
 * Run: node tools/ghidra/scripts/nvram-oracle.mjs [ramDumpPath]
 */

import { readFileSync } from 'node:fs';

import { createBusStub } from '../../../port/src/sysreg.js';
import { verifyTimekeeper, initialiseTimekeeper } from '../../../port/src/boot.js';
import {
  createSettingsImage,
  readSettingsImage,
  unpackSettingsRecord,
  validateTimeFields,
  updateHistory,
  readClock,
  dayNumber,
} from '../../../port/src/nvram-settings.js';

const NVRAM_FILE = 'tools/mame0289/nvram/thrilldgkk/m48t58';
const RAM_FILE = process.argv[2] ?? 'tools/mame0289/dumps/ram.bin';
const RAM_BASE = 0x80000000;

const hex = (value, width = 2) => value.toString(16).padStart(width, '0');
const hexBytes = (bytes) => [...bytes].map((b) => hex(b)).join(' ');

function load() {
  const nvram = readFileSync(NVRAM_FILE);
  const ram = readFileSync(RAM_FILE);
  const bus = createBusStub();
  if (nvram.length !== bus.timekeeper.bytes.length) {
    throw new Error(`NVRAM image is ${nvram.length} bytes, window is ${bus.timekeeper.bytes.length}`);
  }
  bus.timekeeper.bytes.set(nvram);
  return { bus, nvram, ram };
}

/** Copy the two records out exactly as the boot's `0x80046658` does. */
function unpack(bus) {
  const image = createSettingsImage();
  const bytes = readSettingsImage(bus, image);
  const fields = unpackSettingsRecord(image);
  const timeValid = validateTimeFields(bus, image);
  const clock = readClock(bus, image);
  const history = updateHistory(bus, image);
  return { image, bytes, fields, timeValid, clock, history };
}

/** Every offset where `needle` appears in `haystack`. */
function find(haystack, needle) {
  const hits = [];
  for (let offset = 0; offset + needle.length <= haystack.length; offset += 1) {
    let ok = true;
    for (let i = 0; i < needle.length; i += 1) {
      if (haystack[offset + i] !== needle[i]) { ok = false; break; }
    }
    if (ok) hits.push(RAM_BASE + offset);
  }
  return hits;
}

/** Mismatching bytes between `buffer` and the dump at `address`. */
function diffAt(ram, buffer, address, limit = 10) {
  const offset = address - RAM_BASE;
  const diffs = [];
  for (let i = 0; i < buffer.length; i += 1) {
    if (ram[offset + i] !== buffer[i]) diffs.push({ offset: i, port: buffer[i], mame: ram[offset + i] });
  }
  return { count: diffs.length, first: diffs.slice(0, limit) };
}

/**
 * Where the buffer was copied, searched around `centre`: the highest-agreement 4-byte-aligned base
 * plus its mismatch list. The unpack's output is partly overwritten by later runtime code, so the
 * match is expected to be strong rather than perfect.
 */
function locate(ram, buffer, centre, radius = 0x2000) {
  let best = null;
  const start = Math.max(0, centre - RAM_BASE - radius) & ~3;
  const end = Math.min(ram.length - buffer.length, centre - RAM_BASE + radius);
  for (let offset = start; offset < end; offset += 4) {
    let score = 0;
    for (let i = 0; i < buffer.length; i += 17) if (ram[offset + i] === buffer[i]) score += 1;
    if (!best || score > best.score) best = { base: RAM_BASE + offset, score };
  }
  if (!best) return null;
  // Refine around the winner at every byte offset, then report the full mismatch list.
  let refined = best;
  for (let delta = -3; delta <= 3; delta += 1) {
    const base = best.base + delta - RAM_BASE;
    if (base < 0 || base + buffer.length > ram.length) continue;
    let score = 0;
    for (let i = 0; i < buffer.length; i += 1) if (ram[base + i] === buffer[i]) score += 1;
    if (score > (refined.exactScore ?? -1)) refined = { base: RAM_BASE + base, exactScore: score };
  }
  return { base: refined.base, sampled: best.score, diff: diffAt(ram, buffer, refined.base) };
}

function main() {
  const { bus, nvram, ram } = load();
  const report = { ramDump: RAM_FILE, ramBytes: ram.length };

  // --- Oracle 1: the NVRAM image is self-consistent and our gate accepts it ----------------
  report.storedWords = [bus.read16(0x7d020010), bus.read16(0x7d020012), bus.read16(0x7d020014)].map((w) => hex(w, 4));
  report.verify = verifyTimekeeper(bus);
  report.recomputedWords = initialiseTimekeeper(bus).map((w) => hex(w, 4));
  report.record = hexBytes(nvram.subarray(0x20, 0x20 + 0x38));
  report.rtcRegisters = hexBytes(nvram.subarray(0x1ff9, 0x2000));

  // --- Oracle 2: the unpack against the RAM the real boot left behind ----------------------
  const { image, bytes, fields, timeValid, clock, history } = unpack(bus);
  report.readBytes = bytes;
  report.fields = fields;
  report.timeValid = timeValid;
  report.clock = clock;
  report.dayNumber = dayNumber(clock);
  report.history = history;

  // The live record is the NVRAM record before the merge rewrites bytes 0x20-0x27, so search a
  // prefix instead of the whole thing.
  report.recordHits = find(ram, nvram.subarray(0x20, 0x40));
  report.recordTailHits = find(ram, nvram.subarray(0x28, 0x58));

  // Both structures live in the boot's small-data block: the live record is `[r2+1316]` and the
  // settings runtime block is `[r2+4]` (the offsets are in `createSettingsState`'s comment and in
  // boot-handshake.md). So a located record fixes the runtime block 1312 bytes earlier - the dump
  // either agrees there or the port's unpack is wrong.
  const record = report.recordHits[0];
  if (record === undefined) {
    report.runtime = null;
  } else {
    const base = record - (1316 - 4);
    report.recordAddress = hex(record, 8);
    report.runtimeAddress = hex(base, 8);
    report.runtime = {
      diff: diffAt(ram, image.runtime, base),
      mame: hexBytes(ram.subarray(base - RAM_BASE, base - RAM_BASE + 0x120)),
      port: hexBytes(image.runtime),
    };
    // Show that the alignment is a peak and not a plateau: neighbouring bases must score worse.
    report.alignment = [];
    for (let delta = -8; delta <= 8; delta += 4) {
      report.alignment.push({ delta, mismatches: diffAt(ram, image.runtime, base + delta).count });
    }
  }

  console.log(JSON.stringify(report, null, 2));
}

main();
