/**
 * The boot's sound-control ramp: `0x8008A78C`, `0x8008A528` and the two pulse primitives.
 *
 * `0x80002238` calls `0x8008A78C`, the fourth of the boot's sixteen init calls and the first one in
 * the sequence that drives a device rather than RAM. `hornet.cpp` has its register at offset 5 of
 * the write-only sysreg block (`0x7D010005`) and calls it the Sound Control Register - two
 * channels of four lines each:
 *
 *   0x80 MODE1   0x40 MUTE1   0x20 DEEN1   0x10 ATCK1
 *   0x08 MODE0   0x04 MUTE0   0x02 DEEN0   0x01 ATCK0
 *
 * The driver logs it and reacts to nothing, because what it drives is analog: the way to move the
 * cabinet's volume from software is to *pulse* the attack lines one step at a time. That is exactly
 * what these two routines do - three writes to the register with `udelay(15)` between them, one
 * pulse per volume step:
 *
 *   8008a3d8  addic r31,r0,0x2f70    ; r0 = 0x7d010000, so r31 = 0x7d012f70
 *   8008a3dc  li    r30,0x44         ; MUTE1|MUTE0
 *   8008a3e0  stb   r30,[r31-12139]  ; 0x7d010005 = 0x44
 *   8008a3e4  li    r3,0xf
 *   8008a3e8  bl    0x8000a9d4       ; udelay(15)
 *   8008a3ec  li    r0,0x55          ; the mutes plus ATCK1|ATCK0
 *   8008a3f0  stb   r0,[r31-12139]   ; 0x7d010005 = 0x55
 *   8008a3f4  li    r3,0xf / bl udelay(15)
 *   8008a3fc  stb   r30,[r31-12139]  ; and back to 0x44
 *
 * `0x8008A42C` (0x8008a438-0x8008a46c) is the same shape with `0x00 / 0x11 / 0x00`: ATCK pulsed
 * with both mutes released. Those are the ramp's two directions - `0x8008A528` uses `0x8008A3C4`
 * while the level is falling and `0x8008A42C` while it is rising.
 *
 * What the port models is the traffic and the time, because that is what the software's behaviour
 * consists of: N register writes and N x 45 us of `udelay`. What the analog volume did with those
 * pulses is outside anything the port can observe.
 */

import { SYSREG_WRITE } from './sysreg.js';
import { udelay } from './timing.js';

/** System Register 1's neighbour: offset 5 of the sysreg write window. */
export const SOUND_CONTROL = SYSREG_WRITE.base + 0x5;

/** `li r3,0xf` before every `bl 0x8000a9d4` in the pulse primitives. */
export const PULSE_DELAY_US = 15;

/** `0x8008A3C4`: mute both channels, pulse attack, mute again - a step down. */
export const STEP_DOWN = Object.freeze([0x44, 0x55, 0x44]);

/** `0x8008A42C`: attack pulsed with the mutes released - a step up. */
export const STEP_UP = Object.freeze([0x00, 0x11, 0x00]);

/** `cmpwi r29,0x40` at 0x8008A7C0: the full-scale sweep is 64 pulses. */
export const FULL_SCALE_PULSES = 0x40;

/**
 * The level -> pulse-count table at `[r2+2916]`, 32 entries.
 *
 * Read out of the machine rather than inferred (`probe51`): r2 = 0x80247AA4, so the pointer is
 * `[r2+2916]` = 0x80239568, and the bytes there climb 0, 2, 4, 6, 8, 11, ... to 63 over levels
 * 0-31 - about two pulses per level, which is what makes the 64-pulse full-scale sweep below a
 * reset to level 0. The byte after the table (0x45) is the start of the string data that follows
 * it in RAM, which is how the table's length is known.
 */
export const LEVEL_TABLE = Object.freeze([
  0, 2, 4, 6, 8, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 32,
  34, 36, 38, 40, 42, 44, 46, 48, 50, 53, 55, 57, 59, 61, 63, 63,
]);

export const MAX_LEVEL = LEVEL_TABLE.length - 1;

/**
 * The level the boot ramps to.
 *
 * The ROM takes it from r3, which at 0x80002238 is the return of the preceding call (0x80046658).
 * The port does not model that routine's return yet, so the value comes from the machine's own end
 * state instead: `probe51` reads the level word as 20 once the boot is done, and global+106 - the
 * byte the routine's second call site (0x800022E0) passes - is also 20. When 0x80046658 produces
 * its result, this constant becomes that value and nothing else changes.
 */
export const BOOT_SOUND_LEVEL = 0x14;

/** The machine's level, the word `[r2+2912]` points at. Zeroed at the start of every call. */
export function createVolume() {
  return { level: 0 };
}

/**
 * `table[from] - table[to]`, the number of pulses between two levels.
 *
 * The ROM indexes with the raw level and would read past the table's 32 entries above 31 (into the
 * string data at 0x80239588); the port clamps instead, because no call site it runs passes more
 * than 31 - the measured drop is to level 0 and the measured target is 20.
 */
export function pulsesBetween(from, to) {
  return Math.abs(LEVEL_TABLE[clampLevel(from)] - LEVEL_TABLE[clampLevel(to)]);
}

function clampLevel(level) {
  const n = level | 0;
  return n < 0 ? 0 : n > MAX_LEVEL ? MAX_LEVEL : n;
}

/** One pulse: the three writes, each followed by `udelay(15)`. */
export function soundPulse(bus, clock, sequence) {
  for (const value of sequence) {
    bus.write8(SOUND_CONTROL, value);
    udelay(bus, clock, PULSE_DELAY_US);
  }
}

/** `count` pulses in one direction. Returns the pulse count, which is all the ROM varies. */
export function emitPulses(bus, clock, sequence, count) {
  for (let i = 0; i < count; i += 1) soundPulse(bus, clock, sequence);
  return count;
}

/**
 * `0x8008A528` — move the level to `target`, one pulse per table step, and store the new level.
 *
 *   8008a52c  lwz   r30,[r2+2912]   ; pointer to the level word
 *   8008a534  lwz   r28,[r30+0]     ; current level
 *   8008a538  addi  r29,r3,0        ; target
 *   8008a550  ble   0x8008a598      ; target >= current -> the rising branch
 *   8008a554  lbzx  r4,r27,r28      ; table[current]
 *   8008a558  lbzx  r5,r27,r29      ; table[target]
 *   8008a55c  subfc r4,r5,r4        ; pulses = table[current] - table[target]
 *   8008a568  bl    0x8008a3c4      ; one falling step per pulse
 *   8008a584  stw   r29,[r30+0]     ; the new level, stored even when no pulse was needed
 *
 * The rising branch (0x8008a598-0x8008a5d0) is the same with 0x8008A42C and
 * `table[target] - table[current]`.
 */
export function rampTo(bus, clock, volume, target) {
  const from = volume.level;
  const level = clampLevel(target);
  const count = pulsesBetween(from, level);
  const direction = level < from ? 'down' : 'up';
  emitPulses(bus, clock, direction === 'down' ? STEP_DOWN : STEP_UP, count);
  volume.level = level;
  return { from, target: level, direction, pulses: count };
}

/**
 * `0x8008A78C` — the init call, and the whole of it:
 *
 *   8008a7ac  stb  r31,[r30+19]    ; [global+0x13] = 0
 *   8008a7a8  lwz  r3,[r2+2912]
 *   8008a7b4  stw  r31,[r3+0]      ; level = 0
 *   8008a7b8  bl   0x8008a3c4      ; 64 times, `cmpwi r29,0x40` / `blt`
 *   8008a7cc  bl   0x8008a528      ; ramp to r3, saved by `stw r3,[r1+64]` on entry
 *   8008a7d0  stw  r31,[r30+260]   ; queue tail = 0  ([global+0x104])
 *   8008a7d4  stw  r31,[r30+256]   ; queue head = 0  ([global+0x100])
 *
 * The 64 raw falls are a full-scale reset: every call drives the volume to the bottom and then
 * brings it back up to the requested level, never adjusting from wherever it happened to be. For
 * the boot's level 20 that is 64 + (table[20] - table[0]) = 64 + 42 = 106 pulses, 318 writes to
 * 0x7D010005 and 4770 us of `udelay`, which is what `detail` reports and what `bus.soundControl`
 * counts.
 *
 * The caller owns the two clears that are not this routine's state: `[global+0x13]` (a byte whose
 * purpose is not established) and the queue head/tail, both of which the boot step applies to the
 * port's own objects.
 */
export function initialiseVolume(bus, clock, volume, target = BOOT_SOUND_LEVEL) {
  const previous = volume.level;
  volume.level = 0;
  const reset = emitPulses(bus, clock, STEP_DOWN, FULL_SCALE_PULSES);
  const ramp = rampTo(bus, clock, volume, target);
  const pulses = reset + ramp.pulses;
  return {
    previous,
    reset,
    ramp,
    pulses,
    writes: pulses * STEP_DOWN.length,
    us: pulses * PULSE_DELAY_US * STEP_DOWN.length,
  };
}
