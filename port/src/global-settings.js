/**
 * The settings record into the global block: `0x800474B8`, called from `0x80046668`.
 *
 * `0x80046658` (the port's step at `0x8000222C`) calls this once, after copying the 0x38-byte live
 * record onto its stack at `[r1+0x40]`:
 *
 *   80046660  bl  0x800469a0      ; the 0x38-byte record to [r1+0x40]
 *   80046668  bl  0x800474b8      ; this routine: record -> global block
 *
 * The routine is a long run of read-clamp-store triples over `global+0x59..+0x7E`, `global+0x10A`
 * and a halfword block at `[r2+0x218]+0x80..0x88`. The eight fields below are the ones the screen
 * record at `0x8004E2D4` reads back out (`global+0x60..+0x65`, plus `+0x67` and `+0x6A`); they are
 * ported here. The rest of the routine's destinations are named in `unported` rather than modelled,
 * and none of them is read by any step the port runs.
 *
 * The rules, each `lbz` -> `cmpli` -> `stb` -> `ble` with a fallback in the delay slot's branch:
 *
 *   80047770  +0x60 = rec[0x14], > 1                    -> 0
 *   80047788  +0x61 = rec[0x15], > 1                    -> 0
 *   800477d0  +0x62 = rec[0x18], < 1 or > 0x10          -> 2
 *   800477f0  +0x63 = rec[0x19], < 1 or > 0x10          -> 2
 *   800477a0  +0x64 = rec[0x16], > 0x1F                 -> 0x0F
 *   800477b8  +0x65 = rec[0x17], > 0x1F                 -> 0x0F
 *   80047728  +0x67 = rec[0x11], > 2                    -> 0
 *   80047710  +0x6a = rec[0x10], > 0x1E                 -> 0x14
 *   80047740  +0x6b = rec[0x12], > 1                    -> 1
 *   80047758  +0x6c = rec[0x13], > 1                    -> 1
 *   80047818  +0x10A = rec[0x1C], signed, < 0 or > 3     -> 0
 *
 * `probe 78` reads the result from frame 490 on: `global+0x60..0x6A = 00 00 02 02 0F 0F 00 00 00 00 14`.
 * Those are what the cabinet's saved record produces. In the NVRAM image MAME wrote for this cab
 * (`port/fixtures/thrilldgkk-m48t58.bin`) `rec[0x10..0x19]` read `14 00 01 01 00 00 0F 0F 02 02`,
 * every one inside its range here, and every one equal to the fallback its rule takes when a value is
 * out of range. So either input gives the same eleven bytes: the saved record by passing straight
 * through, a record of `0xFF` by missing every range. The boot clamps the record it reads out of
 * NVRAM (`readSettingsRecord`), which on a set-up cabinet is the saved one, so these eleven bytes
 * are real values on the passing path; the fallbacks only cover a record whose fields are unset.
 */

/** The record offsets the eight ported fields read, in the order the routine reads them. */
export const GLOBAL_SETTINGS_FIELDS = Object.freeze([
  { at: 0x60, record: 0x14, fallback: 0x00, low: 0, high: 1 },
  { at: 0x61, record: 0x15, fallback: 0x00, low: 0, high: 1 },
  { at: 0x62, record: 0x18, fallback: 0x02, low: 1, high: 0x10 },
  { at: 0x63, record: 0x19, fallback: 0x02, low: 1, high: 0x10 },
  { at: 0x64, record: 0x16, fallback: 0x0f, low: 0, high: 0x1f },
  { at: 0x65, record: 0x17, fallback: 0x0f, low: 0, high: 0x1f },
  { at: 0x67, record: 0x11, fallback: 0x00, low: 0, high: 2 },
  { at: 0x6a, record: 0x10, fallback: 0x14, low: 0, high: 0x1e },
  { at: 0x6b, record: 0x12, fallback: 0x01, low: 0, high: 1 },
  { at: 0x6c, record: 0x13, fallback: 0x01, low: 0, high: 1 },
  // `extsb. r4,r0` at 80047814 makes this the one signed field: `blt` sends a negative byte to the
  // 0 fallback, and `cmpi cr1,r4,0x0003` / `ble cr1` keeps 0..3.
  { at: 0x10a, record: 0x1c, fallback: 0x00, low: 0, high: 3, signed: true },
]);

/**
 * `0x800474B8`, over a 0x38-byte record into `state.global`. The caller passes the copy
 * `0x800469A0` took out of NVRAM 0x20 at `0x800474B8`'s own start (`readSettingsRecord`), which is
 * what the machine clamps - there is no RAM record feeding this.
 *
 * A value inside `[low, high]` is stored as it is; anything else becomes `fallback`. The port writes
 * only the fields `GLOBAL_SETTINGS_FIELDS` names, so bytes the routine never touches stay as they
 * were, exactly as on the machine.
 *
 * The fallbacks are the cabinet defaults, not arbitrary fillers: each equals the corresponding byte of
 * the saved record (`03 00 00 00 01 01 0F 00 02 01 01 00 00 00 00 80 14 00 01 01 00 00 0F 0F 02 02 ...`
 * at NVRAM 0x20), which is why a `0xFF` input and the saved record agree byte for byte.
 */
export function applyRecordToGlobal(record, state) {
  const written = {};
  for (const field of GLOBAL_SETTINGS_FIELDS) {
    const source = record[field.record] ?? 0;
    // Only `+0x10A` is compared signed (`extsb.` + `blt` at 80047814); every other field is a plain
    // unsigned range test, so a byte of 0x80 is 128 there and -128 here.
    const compared = field.signed ? (source << 24) >> 24 : source;
    const value = compared < field.low || compared > field.high ? field.fallback : source;
    state.global.write8(field.at, value);
    written[`0x${field.at.toString(16).padStart(2, '0')}`] = {
      record: `0x${field.record.toString(16).padStart(2, '0')}`,
      source,
      value,
      clamped: value !== source,
    };
  }

  return {
    at: '0x800474B8',
    caller: '0x80046668',
    written,
    record: Array.from(record),
    global: [0x60, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a].map((at) =>
      state.global.read8(at),
    ),
    // The game mode the LAN bring-up's argument comes from (`0x80002260` reads it back out).
    gameMode: state.global.read8(0x10a),
    unported: [
      '0x80047520-0x800476e0: global+0x70..+0x7E from rec[0x03..0x0C] and the prior global+0x51',
      '0x800476e4-0x8004770c: global+0x59..+0x5F',
      '0x80047830: global+0x7E from rec[0x26], and the halfword block at [r2+0x218]+0x80..0x88',
    ],
  };
}
