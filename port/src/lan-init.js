/**
 * `0x8000D2DC` - the init call at `0x80002268`: the LAN board's bring-up and the pool it keeps.
 *
 * The call site, which is also where the argument comes from:
 *
 *   8000225c  bl  0x80050A28        ; the 2D init (previous step)
 *   80002260  lbz r0,0x010A(r30)    ; global+0x10A - game mode, clamped to 0..3 by 0x80047810
 *   80002264  extsb r3,r0
 *   80002268  bl  0x8000D2DC        ; this routine
 *   8000226c  bl  0x800A6AF4
 *
 * and the routine itself:
 *
 *   8000d2e4  addi r31,r3,0               ; r31 = the argument
 *   8000d2f0  bl   0x80001528             ; mfspr r3,tblo - the timebase's low word
 *   8000d2f4  lwz  r4,0x54(r2)            ; the stamp slot [r2+0x54]
 *   8000d2f8  lwz  r30,0x58(r2)           ; r30 = the pool base, 0x80251BAC
 *   8000d2fc  li   r5,0x1C34
 *   8000d300  stw  r3,0x0000(r4)          ; [r2+0x54] = tblo
 *   8000d304  mtspr ctr,r5
 *   8000d308  lwz  r4,0x68(r2)            ; r4 = the slot table, 0x802537E4
 *   8000d30c  li   r6,0
 *   8000d310  addic r3,r30,-1
 *   8000d314  stbu r6,0x0001(r3)          ; 7220 bytes of zero
 *   8000d318  bdnz 0x8000D314
 *   8000d31c  addic r3,r4,-0x01F4         ; r3 = the table - 0x1F4, so the first stbu hits it
 *   8000d320  li   r4,4 / mtspr ctr,r4
 *   8000d328  li   r5,0xFFFFFFFF
 *   8000d32c  stbu r5,0x01F4(r3)          ; **stbu is a byte store**: one 0xFF per slot
 *   8000d330  bdnz 0x8000D32C
 *   8000d334  li   r3,0x1F0
 *   8000d338  sth  r3,0x0008(r30)         ; pool+0x08 = 0x01F0
 *   8000d33c  li   r3,0x1FC
 *   8000d340  stb  r4,0x0002(r30)         ; pool+0x02 = 4   (r4 is still 4)
 *   8000d344  sth  r31,0x0006(r30)        ; pool+0x06 = the argument
 *   8000d348  stb  r6,0x0001(r30)         ; pool+0x01 = 0   (r6 is still 0)
 *   8000d34c  stw  r3,0x0010(r30)         ; pool+0x10 = 0x000001FC
 *   8000d350  bl   0x8000D138             ; the LAN bring-up (below)
 *   8000d354  lha  r3,0x0006(r30)         ; the argument back, sign-extended
 *   8000d358  bl   0x8000D0E0             ; the LANC2 configuration (below)
 *
 * The four `stbu r5,0x1F4(r3)` stores write one byte each, not a word: `stbu` is "store byte with
 * update". `probe 85` reads the four slots as `FF 00 00 00` at frame 558, which is a single 0xFF
 * with the zeroed neighbours, and a word store would have shown `FF FF FF FF`.
 *
 * `0x8000D138`, the bring-up, in full:
 *
 *   8000d140  li   r5,0x7D010000 / addic r31,r5,0x2F70   ; r31 = 0x7D012F70
 *   8000d14c  lwz  r4,0x0004(r2)                         ; the global block
 *   8000d158  lbz  r5,0x0008(r4) / andi. r5,r5,0x00BF
 *   8000d164  stb  r5,-0x2F6C(r31)                       ; 0x7D010004 = global+0x08, COMRES low
 *                                                        ; (the shadow is not zero: it carries
 *                                                        ; the ADC lines too, 0x0C in the port)
 *   8000d168  lbz  r5,0x0008(r4) / ori r5,r5,0x0040
 *   8000d174  stb  r5,0x0008(r4)                         ; global+0x08 |= 0x40
 *   8000d178  lbz  r4,0x0008(r4)
 *   8000d180  stb  r4,-0x2F6C(r31)                       ; 0x7D010004 = global+0x08, COMRES high
 *   8000d184  bl   0x80001200                            ; mtdcr DCR 3, r3 = 0xD03C058F
 *   8000d188  li   r4,0x7D040000 / addic r28,r4,0x2F40   ; r28 = 0x7D042F40
 *   8000d190  lbz  r4,-0x2F00(r28)                       ; 0x7D040040
 *   8000d194  rlwinm r4,r4,28,28,31 / mtcrf 0x01,r4
 *   8000d1a0  beq  cr7,0x8000D1CC                        ; bit 5 set -> skip the wait loop
 *   8000d1a4  bl   0x8000C30C                            ; the LAN service call
 *   8000d1a8  li   r3,0x03E8 / bl 0x8000A9D4             ; udelay(1000)
 *   8000d1b0  cmpi r27,0x03E8 / bgt 0x8000D29C           ; 1000 passes -> return 1
 *   8000d1cc  lwz  r3,0x006C(r2) / lwz r4,0x0070(r2)
 *   8000d1d4  bl   0x8000C4E0                            ; the receive queue's two arguments
 *   8000d1d8  lbz  r4,-0x2F00(r28) / rlwinm / mtcrf
 *   8000d1e4  li   r27,1 / li r3,0x03E8
 *   8000d1ec  bgt  cr7,0x8000D218                        ; bit 6 set -> skip the wait loop
 *   8000d1f0  bl   0x8000A9D4 / bl 0x8000C30C            ; the same 1000-pass wait, return 3
 *   8000d218  bl   0x8000C30C / li r3,0x2710 / bl 0x8000A9D4   ; udelay(10000)
 *   8000d224  bl   0x8000C30C
 *   8000d228  stb  r29,-0x2F20(r28)                      ; 0x7D040020 = 0   (r29 = 0)
 *   8000d22c  li   r3,0x2710 / bl 0x8000A9D4             ; the loop at 0x8000D230, 0x32 times
 *   8000d234  bl   0x8000C30C / addic r30,1 / cmpi 0x32 / blt
 *   8000d248  li   r4,0x0080 / stb r4,-0x2F20(r28)       ; 0x7D040020 = 0x80
 *   8000d250  li   r4,0x7D050000 / addic r30,r4,0x2F30
 *   8000d258  li   r4,0x00FF / stb r29,-0x2F2C(r30)      ; 0x7D050004 = 0
 *   8000d260  stb  r4,-0x2F70(r31)                       ; 0x7D010000 = 0xFF (LED off)
 *   8000d264  li   r4,0xD0380000 / addic r3,r4,0x4372    ; r3 = 0xD0384372
 *   8000d26c  bl   0x80001200                            ; mtdcr DCR 3
 *   8000d270  stb  r29,-0x2F2C(r30)                      ; 0x7D050004 = 0 again
 *   8000d274  li   r3,0 / b 0x8000D2B8                   ; return 0
 *
 * `0x8000D0E0`, the configuration, is ten byte stores into LANC2 (`r4 = 0x7D050000 + 0x2F30`,
 * the same biased-base idiom as everywhere else in this ROM):
 *
 *   8000d0e8  lwz  r0,0x0010(r5)              ; the pool's +0x10 = 0x1FC
 *   8000d0f4  stb  r5,-0x2F25(r4)             ; 0x7D05000B = 0x20
 *   8000d0f8  stb  r3,-0x2F2B(r4)             ; 0x7D050005 = the argument
 *   8000d0fc  srawi r3,r0,8                   ; 0x01
 *   8000d100  stb  r3,-0x2F14(r4)             ; 0x7D05001C = 0x01
 *   8000d108  stb  r0,-0x2F13(r4)             ; 0x7D05001D = 0xFC
 *   8000d10c  stb/stb/stb/stb r3(0),-0x2F24..-0x2F21(r4)  ; 0x7D05000C..0x0F = 0
 *   8000d120  stb  r3(1),-0x2F2C(r4)          ; 0x7D050004 = 1
 *
 * Ported: the pool and its header and slot flags, the timebase slot (as an unported value - the
 * port has no timebase), the COMRES pulse through the sysreg shadow, both status polls against the
 * measured `0x7D040040`, the two LANC1 control stores, the timing of the two 10 ms waits and the
 * fifty-iteration loop, the LANC2 configuration, the LED store and the routine's return of 0.
 *
 * Not ported, and named in `detail.unported`: `0x80001528` (the timebase, so pool+0x54's target
 * stays empty), `0x80001200` (`mtdcr DCR 3` - the port has no DCR file, see `BOOT_CPU_CONTROL`),
 * `0x8000C30C` (the service routine the loop calls 52 times), `0x8000C4E0` (the receive queue's
 * two-argument initialisation) and `0x800000D8` (the print behind the two timeout returns).
 *
 * The measured frame: `probe 85` puts the pool's init and the pulse at frame 557-558, with
 * `0x7D040040` reading 0x60 from 558 on; `probe 85` at frame 694 and `probe 86` read the LANC2
 * bytes as `+4 = 01`, `+5 = 00`, `+0B = 20`, `+1C = 01`, `+1D = FC`, which is exactly what the ten
 * stores above leave. `tools/verify-console.mjs` compares the pool's header, the slot flags and
 * those five LANC2 bytes against those measurements.
 */

import { LANC1_ALWAYS, LANC1_CONTROL, LANC1_READY_BIT, LANC1_STATUS, LANC2, LANC_COMRES } from './lan-board.js';
import { udelay } from './timing.js';

/** The pool's length: `li r5,0x1C34` at 0x8000D2FC, cleared by the `stbu` loop at 0x8000D314. */
export const LAN_POOL_BYTES = 0x1c34;

/** The slot table's stride: `stbu r5,0x01F4(r3)` at 0x8000D32C. */
export const LAN_SLOT_STRIDE = 0x1f4;

/** Four slots: `li r4,4` at 0x8000D320. */
export const LAN_SLOTS = 4;

/** Each slot's single-byte flag, `0xFF` from `li r5,0xFFFFFFFF` stored as a byte. */
export const LAN_SLOT_FREE = 0xff;

/** The pool's header stores, as offsets into `state.lan.pool`. */
export const LAN_HEADER = Object.freeze({
  /** `stb r4,0x0002(r30)` - 4, the number of slots the pool describes. */
  slots: 0x02,
  /** `sth r31,0x0006(r30)` - the caller's argument, game mode 0..3. */
  argument: 0x06,
  /** `sth r3,0x0008(r30)` - 0x1F0. */
  recordBytes: 0x08,
  /** `stw r3,0x0010(r30)` - 0x1FC, the pair `0x8000D0E0` sends to LANC2+0x1C. */
  pairBytes: 0x10,
});

/** `0x1F0`: what `0x8000D0E0`'s caller leaves in the pool's +0x08 halfword. */
export const LAN_RECORD_BYTES = 0x01f0;

/** `0x1FC`: the value at pool+0x10, which the configuration splits into 0x01/0xFC. */
export const LAN_PAIR_BYTES = 0x01fc;

/** `udelay(1000)` between the polls' passes, and the 1000-pass bound (`li r3,0x3E8`). */
export const LAN_POLL_DELAY_US = 1000;
export const LAN_POLL_LIMIT = 0x3e8;

/** `udelay(0x2710)` in the fifty-iteration loop, and `li r30,0` / `cmpi r30,0x32`. */
export const LAN_SETTLE_DELAY_US = 0x2710;
export const LAN_SETTLE_PASSES = 0x32;

/**
 * The 7220-byte pool and the four-byte slot table, in RAM the port keeps next to the settings.
 *
 * `[r2+0x58]` is 0x80251BAC and `[r2+0x68]` is 0x802537E4 - four bytes past the pool's end, which
 * is why they are two objects here rather than one buffer with a hole.
 */
export function createLanState() {
  return {
    pool: new Uint8Array(LAN_POOL_BYTES),
    slots: new Uint8Array(LAN_SLOTS),
    // `[r2+0x54]`, where `mfspr tblo` lands. Null: the port has no timebase, and nothing it runs
    // reads the stamp (see `unported`).
    time: null,
  };
}

const readU32 = (bytes, at) =>
  ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;

/**
 * One status poll. `bit` is the bit of `0x7D040040` the ROM branches on, `limit` its pass count and
 * `delay` the `udelay` between attempts.
 *
 * The ROM reads once before the loop and then re-reads at the loop's tail, so a machine whose bit
 * is already set never delays at all - which is what `probe 85` shows on this cabinet (0x60 at
 * frame 558, `0x8000D0E0`'s stores long before frame 694).
 */
function pollStatus(bus, clock, bit, limit, delay) {
  let passes = 0;
  for (;;) {
    passes += 1;
    const status = bus.read8(LANC1_STATUS);
    if ((status & bit) !== 0) return { passes, timedOut: false, status };
    if (passes > limit) return { passes, timedOut: true, status };
    udelay(bus, clock, delay);
  }
}

/**
 * `0x8000D138`'s deterministic frame: the COMRES pulse, both polls, the settle loop and the four
 * trailing stores. Returns what it did, including the polls' pass counts, so a caller can see
 * whether the machine's measured status was the one that made it skip the waits.
 */
export function bringUpLan(bus, state, clock) {
  const shadow = state.global.read8(0x08);
  // 8000d158-8000d180: COMRES low, the shadow updated, COMRES high.
  bus.write8(LANC_COMRES.address, shadow & ~LANC_COMRES.bit);
  state.global.write8(0x08, shadow | LANC_COMRES.bit);
  bus.write8(LANC_COMRES.address, state.global.read8(0x08));
  const comres = {
    shadowBefore: shadow,
    low: shadow & ~LANC_COMRES.bit,
    high: state.global.read8(0x08),
  };

  // 8000d184: `mtdcr DCR 3` = 0xD03C058F, then the first poll (bit 5, 1000 passes of 1 ms).
  const first = pollStatus(bus, clock, LANC1_READY_BIT, LAN_POLL_LIMIT, LAN_POLL_DELAY_US);
  // 8000d1cc: 0x8000C4E0([r2+0x6C],[r2+0x70]) sits here - the receive queue's initialisation.
  const second = pollStatus(bus, clock, LANC1_ALWAYS, LAN_POLL_LIMIT, LAN_POLL_DELAY_US);
  // A timeout returns 1 (first poll) or 3 (second) before any of the stores below.
  if (first.timedOut || second.timedOut) {
    return { comres, first, second, control: null, lan2: null, led: null, value: first.timedOut ? 1 : 3 };
  }

  // 8000d218-0x8000d224: two service calls around a 10 ms wait.
  udelay(bus, clock, LAN_SETTLE_DELAY_US);
  // 8000d228: LANC1+0x20 = 0.
  bus.write8(LANC1_CONTROL, 0x00);
  // 8000d22c-0x8000d244: fifty passes of (10 ms, a service call).
  for (let pass = 0; pass < LAN_SETTLE_PASSES; pass += 1) udelay(bus, clock, LAN_SETTLE_DELAY_US);
  // 8000d248-0x8000d270: the control byte up, the LED off, the second mtdcr, LANC2+0x04 = 0.
  bus.write8(LANC1_CONTROL, 0x80);
  bus.write8(LANC2.base + 0x04, 0x00);
  bus.write8(0x7d010000, 0xff);
  bus.write8(LANC2.base + 0x04, 0x00);

  return {
    comres,
    first,
    second,
    control: bus.lan.control,
    controlWrites: bus.lan.controlWrites,
    lan2: null,
    led: 0xff,
    value: 0,
  };
}

/**
 * `0x8000D0E0`: ten byte stores into LANC2, the argument into `+0x05` and the pool's `+0x10`
 * halfword split across `+0x1C`/`+0x1D`.
 */
export function configureLan2(bus, state, argument) {
  const pair = readU32(state.lan.pool, LAN_HEADER.pairBytes);
  const store = (offset, value) => {
    bus.write8(LANC2.base + offset, value & 0xff);
    return { at: `0x${(LANC2.base + offset).toString(16)}`, value: value & 0xff };
  };

  // The ROM's store order: 0x0B, 0x05, 0x1C, 0x1D, 0x0C-0x0F, 0x04.
  const writes = [];
  writes.push(store(0x0b, 0x20));
  writes.push(store(0x05, argument));
  writes.push(store(0x1c, pair >>> 8));
  writes.push(store(0x1d, pair));
  for (const offset of [0x0c, 0x0d, 0x0e, 0x0f]) writes.push(store(offset, 0x00));
  writes.push(store(0x04, 0x01));
  return { pair, writes, value: 0 };
}

/**
 * `0x8000D2DC` over `state.lan`, `state.global` and the bus's LAN board.
 *
 * `clock` is `bootSequence`'s, because the two 10 ms waits and the fifty-pass loop are real waits
 * the ROM's own `udelay` performs - the same 520 ms it spends on the cabinet.
 */
export function initialiseLan(bus, state, clock = { us: 0 }) {
  const pool = state.lan.pool;
  // 8000d2f0-0x8000d300: the timebase stamp. The port has no timebase, so `state.lan.time` stays
  // null and the slot `[r2+0x54]` points at is named in `unported` rather than filled with a value
  // nothing measured.
  // 8000d310-0x8000d318: the 0x1C34-byte clear.
  pool.fill(0x00);
  // 8000d31c-0x8000d330: four single 0xFF bytes, 0x1F4 apart.
  state.lan.slots.fill(LAN_SLOT_FREE);

  // 80002260-0x80002264: r3 = `extsb` of global+0x10A, which 0x80047810 clamps to 0..3.
  const raw = state.global.read8(0x10a);
  const argument = (raw << 24) >> 24;

  // 8000d334-0x8000d34c: the header, in the ROM's store order.
  pool[LAN_HEADER.recordBytes] = LAN_RECORD_BYTES >>> 8;
  pool[LAN_HEADER.recordBytes + 1] = LAN_RECORD_BYTES & 0xff;
  pool[LAN_HEADER.slots] = LAN_SLOTS;
  pool[LAN_HEADER.argument] = (argument >> 8) & 0xff;
  pool[LAN_HEADER.argument + 1] = argument & 0xff;
  pool[0x01] = 0x00;
  pool[LAN_HEADER.pairBytes] = LAN_PAIR_BYTES >>> 24;
  pool[LAN_HEADER.pairBytes + 1] = (LAN_PAIR_BYTES >>> 16) & 0xff;
  pool[LAN_HEADER.pairBytes + 2] = (LAN_PAIR_BYTES >>> 8) & 0xff;
  pool[LAN_HEADER.pairBytes + 3] = LAN_PAIR_BYTES & 0xff;

  const lan = bringUpLan(bus, state, clock);
  // 8000d354: `lha r3,0x0006(r30)` - the header's own halfword, sign-extended.
  const reloaded = (pool[LAN_HEADER.argument] << 8) | pool[LAN_HEADER.argument + 1];
  const configuration = lan.value === 0 ? configureLan2(bus, state, reloaded) : null;

  return {
    at: '0x8000d2dc',
    pool: {
      bytes: LAN_POOL_BYTES,
      // The header bytes the routine writes, as one string for the check.
      header: Array.from(pool.subarray(0, 0x1e), (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(''),
      slots: Array.from(state.lan.slots),
      stride: LAN_SLOT_STRIDE,
    },
    argument,
    time: state.lan.time,
    comres: lan.comres,
    polls: { first: lan.first, second: lan.second },
    control: {
      offset: `0x${(LANC1_CONTROL - 0x7d040000).toString(16)}`,
      value: lan.control,
      writes: lan.controlWrites,
    },
    lan2: configuration?.writes ?? null,
    lan2Pair: configuration?.pair ?? null,
    led: lan.led,
    value: lan.value,
    unported: [
      '0x80001528: mfspr tblo, stored through [r2+0x54] - the port has no timebase, so the stamp stays null',
      '0x80001200: mtdcr DCR 3 (0xD03C058F, then 0xD0384372) - the port has no DCR file',
      '0x8000c30c: the LAN service call the handshake makes 52 times (timebase-gated, writes sysreg/LANC)',
      '0x8000c4e0: the receive queue initialisation between the two polls ([r2+0x6C], [r2+0x70])',
      '0x800000d8: the print behind the two timeout returns (1 and 3); this cabinet times neither out',
    ],
  };
}
