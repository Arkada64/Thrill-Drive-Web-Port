/**
 * `0x80042E94` - the init call at `0x80002258`: the analog limits block.
 *
 * Disassembly (`dumps/ram.bin` under `tools/mame0289`, basepc 0x80042E94):
 *
 *   80042ea0  bl   0x80043C2C        ; the ADC's config commands (0x08, 0x8D) over 0x7D010004
 *   80042ea4  lwz  r5,0x0004(r2)     ; the global block
 *   80042eac  lbz  r0,0x0011(r5)     ; global+0x11 picks the tail (see below)
 *   80042eb0  lwz  r3,0x0218(r2)     ; the input block - the one 0x800474B8 fills at +0x80..+0x88
 *   80042ec0  addic r4,r3,-1
 *   80042ec4  stb/stb/stb/stbu r0,1..4(r4)
 *   80042ed4  bdnz 0x80042EC4        ; eight times: block 0x00-0x1F = 0
 *   80042ed8  li r6,5 / mtspr ctr,r6 ; five axes
 *   80042edc  addic r4,r3,0x7E       ; r4 = block+0x7E, so `lha 2(r4)` reads block+0x80, +0x82, ...
 *   80042ee8  addic r9,r3,0x2A       ; r9 = block+0x2A, so `sthu ...,8(r9)` writes 0x32, 0x3A, ...
 *
 * per axis i, with v = `lha`(block + 0x80 + 2i):
 *
 *   80042efc  lha  r6,2(r4)          ; i = 0 only: r6 = v
 *   80042f00  srawi/xor/subc/neg     ; r6 = -abs(v)
 *   80042f10  sthu r6,8(r9)          ; block[0x32+8i] = that value
 *   80042f14  lhau r6,2(r4)          ; r6 = v (the same halfword on i = 0, the next one after)
 *   80042f18  sth  r0,4(r9)          ; block[0x36+8i] = 0
 *   80042f1c  srawi/xor/subc         ; r6 = abs(v)
 *   80042f28  sth  r6,2(r9)          ; block[0x34+8i] = abs(v)
 *   80042f2c  bdnz 0x80042EEC
 *
 * So axis 0 gets (-v0, +v0, 0) and axes 1-4 get (0, +vi, 0); on the cabinet's record that is
 * (-1700, 1700, 0) then four (0, 1100, 0) - `probe 80` reads exactly those halfwords.
 *
 * The five sign bytes, from the same limit halfwords:
 *
 *   80042f30  lha r0,0x80(r3) / 80042f38 rlwinm r0,r0,1,0x00000001 / stb r0,0x54(r5)
 *   80042f40  lha r0,0x82(r3) ... 0x55      80042f34  lha r6,0x84(r3) ... 0x56
 *   80042f5c  lha r0,0x86(r3) ... 0x57      80042f60  lha r6,0x88(r3) ... 0x58
 *
 * `rlwinm r0,r0,1,31,31` keeps the LSB of the rotation, which is bit 31 of the halfword: the byte is
 * the limit's sign (1 when negative), not a magnitude. Every cabinet limit is positive, so all five
 * bytes are 0 - `probe 80` reads global+0x54..0x58 = `00 00 00 00 00`.
 *
 * The slope:
 *
 *   80042f44  lha r7,0x32(r3)         ; the stored -abs(v0)
 *   80042f4c  lha r4,0x34(r3)         ; the stored +abs(v0)
 *   80042f74  subc r4,r4,r7           ; divisor = lha(0x34) - lha(0x32)
 *   80042f78  rlwinm r6,r7,16,0,15    ; numerator = (0x32 halfword) << 16
 *   80042f7c  divw r4,r6,r4           ; signed, truncating toward zero
 *   80042f80  sth r4,0x36(r3)         ; -1700 * 65536 / 3400 = -32768 = 0x8000
 *
 * and the branch:
 *
 *   80042f84  beq cr1,0x80042F90      ; cr1 = (global+0x11 == 0), from 80042eb4
 *   80042f88  bl  0x80043388          ; non-zero: the interactive calibration path
 *   80042f90  bl  0x800432BC          ; zero: the ADC table
 *
 * `0x800432BC`, the path the cabinet takes (`probe 80`: global+0x11 = 0 at frames 485-520):
 *
 *   800432d0  addic r3,r31,0x20 / bl 0x80043B24  ; a warm-up read, then 5 -> block 0x20-0x28
 *   800432dc  lhz  r7,0x20(r31)                  ; one per axis, in order 0x20, 0x22, ..., 0x28
 *   800432e0  lbz  r4,0x54(r3) .. 0x58(r3)       ; the five sign bytes written above
 *   8004330c  subfic r7,r7,0x0FFF                ; sign byte non-zero -> 0x0FFF - raw
 *   80043328  sth  r7,0x30(r31)                  ; then 0x38, 0x40, 0x48, 0x50
 *   80043340  stb  r6,0x0E(r3)                   ; global+0x0E = 0
 *   80043348  stb  r4,0x0F(r3)                   ; global+0x0F = 5
 *
 * Ported: the block, the pairs, the slope, the sign bytes, the `0x800432BC` table, and the analog
 * reads behind it. `0x80043B24`/`0x80043E58` drive the ADC12138 that `adc12138.js` models, so block
 * 0x20-0x28 hold real conversions: on the cabinet `03FF 0000 0000 0000 0000`, which the check in
 * `tools/verify-console.mjs` compares byte for byte.
 *
 * Not ported, and named in `detail.unported`: `0x80043C2C` (with `0x80043CD8`) is the ADC's
 * *configuration* bit-bang - it raises CS/CONV on 0x7D010004, clocks the config bytes 0x08 (auto cal)
 * and 0x8D (data out with sign) and waits on EOC - and the model's reset state already has
 * `data_out_sign = 1`, so running it would change nothing this port then reads.
 */

import { readAnalogBank } from './analog-inputs.js';

/** The five limit halfwords, from the settings record (`SETTINGS_WORDS` in `nvram-settings.js`). */
export const ANALOG_LIMITS = Object.freeze([0x80, 0x82, 0x84, 0x86, 0x88]);

/** The five pair bases: `sthu ...,8(r9)` from block+0x2A. */
export const ANALOG_PAIRS = Object.freeze([0x32, 0x3a, 0x42, 0x4a, 0x52]);

/** The five `0x0FFF`-scale inputs `0x80043B24` reads the ADC into. */
export const ANALOG_ADC = Object.freeze([0x20, 0x22, 0x24, 0x26, 0x28]);

/** Where `0x800432BC` puts the (possibly inverted) ADC values. */
export const ANALOG_INVERTED = Object.freeze([0x30, 0x38, 0x40, 0x48, 0x50]);

/** The slope halfword, `sth r4,0x36(r3)`. */
export const ANALOG_SLOPE = 0x36;

/** `global+0x54..+0x58`: one sign byte per axis. */
export const ANALOG_SIGN_BYTES = Object.freeze([0x54, 0x55, 0x56, 0x57, 0x58]);

const readSigned = (bytes, at) => (((bytes[at] << 8) | bytes[at + 1]) << 16) >> 16;
const readUnsigned = (bytes, at) => (bytes[at] << 8) | bytes[at + 1];
const writeHalf = (bytes, at, value) => {
  bytes[at] = (value >>> 8) & 0xff;
  bytes[at + 1] = value & 0xff;
};

/** `0x80042E94` over `state.image.players` (the `[r2+0x218]` block) and `state.global`. */
export function configureAnalog(bus, state) {
  const block = state.image.players;
  const global = state.global;

  // 80042ec4-80042ed4: eight `stbu` of zero, block 0x00-0x1F.
  block.fill(0, 0x00, 0x20);

  const limits = ANALOG_LIMITS.map((at) => readSigned(block, at));

  const pairs = [];
  for (let i = 0; i < ANALOG_PAIRS.length; i += 1) {
    const at = ANALOG_PAIRS[i];
    // The first axis is the only one that stores -abs(v): `cmpi r7,0` at 80042eec is true only on
    // the first pass, and later passes keep the `li r6,0` that precedes the branch.
    const first = i === 0 ? -Math.abs(limits[i]) : 0;
    writeHalf(block, at, first);
    writeHalf(block, at + 2, Math.abs(limits[i]));
    writeHalf(block, at + 4, 0);
    pairs.push({ at: `0x${at.toString(16)}`, first, abs: Math.abs(limits[i]) });
  }

  const signs = ANALOG_SIGN_BYTES.map((at, i) => {
    const sign = limits[i] < 0 ? 1 : 0;
    global.write8(at, sign);
    return sign;
  });

  const high = readSigned(block, ANALOG_PAIRS[0]);
  const low = readSigned(block, ANALOG_PAIRS[0] + 2);
  const divisor = low - high;
  // `divw` traps on a zero divisor on the 603e; the port reports it instead of inventing a value.
  const numerator = ((high & 0xffff) << 16) | 0;
  const slope = divisor === 0 ? null : Math.trunc(numerator / divisor);
  if (slope !== null) writeHalf(block, ANALOG_SLOPE, slope);

  const branchRegister = global.read8(0x11);
  let table = null;
  let adcReads = null;
  if (branchRegister === 0) {
    // 800432d0: the five channel reads, before the sign bytes are applied to them.
    adcReads = readAnalogBank(bus, global, block);
    table = ANALOG_ADC.map((adcAt, i) => {
      const raw = readUnsigned(block, adcAt);
      const value = (signs[i] !== 0 ? 0x0fff - raw : raw) & 0xffff;
      writeHalf(block, ANALOG_INVERTED[i], value);
      return { at: `0x${ANALOG_INVERTED[i].toString(16)}`, raw, value };
    });
    global.write8(0x0e, 0);
    global.write8(0x0f, 5);
  }

  return {
    at: '0x80042e94',
    limits,
    pairs,
    signs,
    slope,
    selector: branchRegister,
    branch: branchRegister === 0 ? '0x800432bc' : '0x80043388',
    table,
    adcReads,
    global0e: global.read8(0x0e),
    global0f: global.read8(0x0f),
    block: Array.from(block.subarray(0x20, 0x60)),
    unported: [
      "0x80043c2c-0x80043cc4 (+0x80043cd8): the ADC config bit-bang (modes 0x08 auto cal and 0x8D data out with sign); the model's reset state already matches what it sends, so it changes nothing the port reads",
      '0x80043388: the interactive calibration path, taken only when global+0x11 != 0 (input polling at 0x800540E4, waits at 0x8000A9D4)',
    ],
  };
}
