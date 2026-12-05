/**
 * `0x800531F4` - the cabinet lookup, and the last piece the display timing choice needed.
 *
 * `boot-handshake.md` §35 recorded that `0x800A6AF4` reads `global+0x51` and that the port's value was
 * 0 where the machine's is 4, because nothing in the ported boot wrote it. This is the routine that
 * writes it, and the chain that feeds it:
 *
 *   800465f0  16 bytes of NVRAM 0x7D020000 -> the caller's buffer      (the signature)
 *   800466f4  a 16-bit checksum over it                                (the caller's gate)
 *   800531f4  the lookup: match it against 8 cabinet table slots, and write global+0x50..+0x52
 *
 * The routine itself:
 *
 *   800531f4  lwz r7,0x062C(r2)       ; the table, 8 slots of 0x10 bytes
 *   800531f8  li r4,8 / lwz r5,4(r2)  ; 8 slots, the global block
 *   80053204  stb r6(0),0x0052(r5)    ; all three bytes cleared before the search
 *   80053208  stb r6(0),0x0051(r5)
 *   8005320c  stb r6(0),0x0050(r5)
 *   8005321c  addic r10,r7,-0x10
 *   80053220  lwzu r11,0x10(r10)      ; r11 = slot's pointer, r10 = table + 0x10*i
 *   80053224  lbz r4,0(r11) / extsb / cmpl r9,r4   ; entry[0] vs sig[0]
 *   80053234  lbz r0,1(r11) / lbz r4,1(r3) / extsb / cmpl r4,r0   ; entry[1] vs sig[1]
 *   80053248  ... entry[2] vs sig[2], entry[3] vs sig[3], entry[4] vs sig[4]
 *   80053284  lbz r4,5(r11) / lbz r0,0x000A(r3)    ; entry[5] vs sig[0x0A]
 *   80053298  lbz r4,6(r11) / lbz r0,0x000B(r3)    ; entry[6] vs sig[0x0B]
 *   800532a8  beq cr6,0x800532B4                   ; match -> found
 *   800532ac  addic r8,r8,1 / bdnz 0x80053220      ; else next slot, 8 times
 *   800532b4  cmpli r8,8 / rlwinm r4,r8,4 / addc r4,r7,r4 / bne 0x800532CC
 *   800532c4  li r3,1 / blr                        ; no slot matched -> return 1
 *   800532cc  lbz r0,5(r4) / lbz r4,4(r4)          ; the slot's own +4 and +5
 *   800532d4  stb r8,0x0052(r5)                    ; global+0x52 = the slot index
 *   800532d8  stb r4,0x0051(r5)                    ; global+0x51 = slot[4]
 *   800532dc  stb r0,0x0050(r5)                    ; global+0x50 = slot[5]
 *
 * so the signature is compared in seven bytes - entry[0..4] against sig[0..4], entry[5] against
 * sig[0x0A] and entry[6] against sig[0x0B] - and the two bytes that become `global+0x51`/`+0x50`
 * are read from the *slot* (the 0x10-byte table entry), not from the pointed-to string.
 *
 * The found path then validates the signature further before copying it into the global block:
 *
 *   800532e0  lbz r4,5(r3) / cmpi r4,0 / beq 0x8005330C        ; sig[5] == 0 -> skip the next two
 *   800532f4  lbz r4,6(r3) / cmpi cr1,r4,0 / beq cr1,0x8005330C
 *   80053300  lbz r4,7(r3) / cmpi r4,0 / bne 0x800532C4        ; sig[7] != 0 -> return 1
 *   8005330c  lbz r4,8(r3) / lbz r7,9(r3)
 *   80053314  cmpli r4,0x19 / cmpli cr1,r7,0x98
 *   8005331c  cror cr0[eq],cr0[eq],cr1[eq]                     ; sig[8] == 0x19 OR sig[9] == 0x98
 *   80053320  bne 0x800532C4                                   ; neither -> return 1
 *   80053324-80053348  stb sig[0..4],0x0044..0x0048(r5)       ; the 0x49 store sits between them
 *   80053344  stb 0,0x0049(r5)
 *   8005334c-80053358  lbz sig[8] / lbz sig[9] / rlwimi / sth 0x004A(r5)   ; global+0x4A..4B
 *   80053360  stb sig[0xA],0x004C(r5) / 80053370 stb sig[0xB],0x004D(r5)
 *   8005336c  stb 0,0x004F(r5) / 80053374 stb 0x42,0x004E(r5)
 *   80053368  li r3,0 / blr                                    ; return 0
 *
 * **Measured** (`probe 89`, frame 440; `probe 90`, frames 440 and 700):
 *
 *   [p89] f=440 table=80180340 g50=03 g51=04 g52=07
 *   [p89] slot7 at=801803B0 ptr=800AAEA8 extra=04030100 entry=474B3731334B2A00   ("GK713K*")
 *   [p90] f=440 +44..4F=474B3731330019 984B2A4200
 *
 * and the NVRAM the signature comes from is the cabinet fixture's own first 16 bytes:
 * `47 4B 37 31 33 00 00 00 19 98 4B 2A 41 00 A8 C1` - "GK713", three zero bytes, 0x19, 0x98,
 * "K*", "A", 0x00 and the checksum word 0xA8C1 at +0x0E. Slot 7's `+4`/`+5` are `04`/`03`, which is
 * exactly what the machine's `global+0x51`/`+0x50` hold, and slot 7 is `global+0x52 = 07`.
 *
 * Every table slot is transcribed below from the same run, with its ROM address and its slot
 * address, so the port's table is the machine's table rather than a guess at what the codes mean.
 */

import { TIMEKEEPER } from './timekeeper.js';

/** The signature: 16 bytes of NVRAM at offset 0, copied by `0x800465F0`. */
export const GAME_ID_NVRAM_OFFSET = 0x00;
export const GAME_ID_BYTES = 0x10;

/** `0x800466F4`: the halfword at +0x0E holds the complement of the sum of the seven before it. */
export const GAME_ID_CHECKSUM_AT = 0x0e;

/** The table `[r2+0x62C]` points at, measured at 0x80180340 (probe 89, frame 440). */
export const CABINET_TABLE_BASE = 0x80180340;

/**
 * The fixed `0x42` byte: `li r8,0x42` at 0x800532EC and `stb r8,0x004E(r5)` at 0x80053374. The zero
 * next to it is `stb r6,0x004F(r5)` at 0x8005336C, four instructions earlier.
 */
export const GAME_ID_MARKER = 0x42;

/**
 * The eight slots, in table order. `entry` is the string the slot points at (its first seven bytes
 * are the compared ones), `at`/`slot` are the ROM and table addresses probe 89 read, and
 * `monitor`/`cabinet` are the two bytes the routine writes to `global+0x51`/`global+0x50`.
 *
 * `monitor` is the byte `0x800A6AF4` dispatches on: 0 for the four cabinets that need no display
 * timing change, 1 and 2 for the "UF" and "EA"/"EE" ones, and 4 for this set (`thrilldgkk`,
 * "GK713K*") - which is why the port's selector reads 4 once this routine runs.
 */
export const CABINET_TABLE = Object.freeze([
  { slot: 0, at: 0x800aae70, table: 0x80180340, entry: 'GN713JA', monitor: 0x00, cabinet: 0x00 },
  { slot: 1, at: 0x800aae78, table: 0x80180350, entry: 'GM713JA', monitor: 0x00, cabinet: 0x00 },
  { slot: 2, at: 0x800aae80, table: 0x80180360, entry: 'GP713JA', monitor: 0x00, cabinet: 0x00 },
  { slot: 3, at: 0x800aae88, table: 0x80180370, entry: 'GE713JA', monitor: 0x00, cabinet: 0x00 },
  { slot: 4, at: 0x800aae90, table: 0x80180380, entry: 'GE713UF', monitor: 0x01, cabinet: 0x01 },
  { slot: 5, at: 0x800aae98, table: 0x80180390, entry: 'GK713EA', monitor: 0x02, cabinet: 0x02 },
  { slot: 6, at: 0x800aaea0, table: 0x801803a0, entry: 'GK713EE', monitor: 0x02, cabinet: 0x02 },
  { slot: 7, at: 0x800aaea8, table: 0x801803b0, entry: 'GK713K*', monitor: 0x04, cabinet: 0x03 },
]);

/** Where the match writes: `global+0x50..+0x52`, and the ID block at `global+0x44..+0x4F`. */
export const GLOBAL_MONITOR = 0x51;
export const GLOBAL_CABINET = 0x50;
export const GLOBAL_TABLE_INDEX = 0x52;
export const GLOBAL_ID_BLOCK = 0x44;
export const GLOBAL_ID_BYTES = 0x0c;

/** The seven signature indices the routine compares, in the order it compares them. */
const COMPARED = Object.freeze([0, 1, 2, 3, 4, 0x0a, 0x0b]);

/** `0x800465F0`: the 16-byte signature out of the Timekeeper at NVRAM 0x00. */
export function readGameId(bus) {
  const bytes = new Uint8Array(GAME_ID_BYTES);
  for (let i = 0; i < GAME_ID_BYTES; i += 1) bytes[i] = bus.read8(TIMEKEEPER.base + GAME_ID_NVRAM_OFFSET + i);
  return bytes;
}

/** `0x800466F4`: the 16-bit sum of the seven halfwords, against the complement stored at +0x0E. */
export function verifyGameId(bytes) {
  let sum = 0;
  for (let at = 0; at < GAME_ID_CHECKSUM_AT; at += 2) {
    sum = (sum + ((bytes[at] << 8) | bytes[at + 1])) & 0xffff;
  }
  const stored = (bytes[GAME_ID_CHECKSUM_AT] << 8) | bytes[GAME_ID_CHECKSUM_AT + 1];
  return { sum, expected: ~sum & 0xffff, stored, valid: stored === (~sum & 0xffff) };
}

/**
 * `0x800531F4` over `state.global`.
 *
 * The three global bytes are cleared before the search, so a signature that matches nothing leaves
 * them at 0 and returns 1 - which is what the ROM does, and what the caller treats as "unknown
 * cabinet". A match writes the two slot bytes, then the further ID checks decide whether the
 * signature is copied into the global block and whether the result is 0 or 1.
 */
export function matchCabinetTable(bytes, state) {
  state.global.write8(GLOBAL_TABLE_INDEX, 0x00);
  state.global.write8(GLOBAL_MONITOR, 0x00);
  state.global.write8(GLOBAL_CABINET, 0x00);

  let index = CABINET_TABLE.length;
  for (const entry of CABINET_TABLE) {
    const id = Array.from(entry.entry, (ch) => ch.charCodeAt(0));
    const same = COMPARED.every((at, i) => bytes[at] === id[i]);
    if (same) {
      index = entry.slot;
      break;
    }
  }

  if (index === CABINET_TABLE.length) return { at: '0x800531f4', index: null, signature: null, value: 1 };

  const entry = CABINET_TABLE[index];
  state.global.write8(GLOBAL_TABLE_INDEX, index);
  state.global.write8(GLOBAL_MONITOR, entry.monitor);
  state.global.write8(GLOBAL_CABINET, entry.cabinet);

  // 0x800532e0-0x80053320: the three checks the found path adds before it copies the signature.
  const zeros = bytes[5] === 0 || bytes[6] === 0 || bytes[7] === 0;
  const date = bytes[8] === 0x19 || bytes[9] === 0x98;
  if (!zeros || !date) {
    return { at: '0x800531f4', index, entry: entry.entry, signature: null, value: 1, rejected: { zeros, date } };
  }

  for (let i = 0; i < 5; i += 1) state.global.write8(GLOBAL_ID_BLOCK + i, bytes[i]);
  state.global.write8(GLOBAL_ID_BLOCK + 5, 0x00); // 0x80053344
  state.global.write8(GLOBAL_ID_BLOCK + 6, bytes[8]); // 0x80053358 (sth, high byte)
  state.global.write8(GLOBAL_ID_BLOCK + 7, bytes[9]);
  state.global.write8(GLOBAL_ID_BLOCK + 8, bytes[0x0a]); // 0x80053360
  state.global.write8(GLOBAL_ID_BLOCK + 9, bytes[0x0b]); // 0x80053370
  state.global.write8(GLOBAL_ID_BLOCK + 0x0a, GAME_ID_MARKER); // 0x80053374
  state.global.write8(GLOBAL_ID_BLOCK + 0x0b, 0x00); // 0x8005336c

  return {
    at: '0x800531f4',
    index,
    entry: entry.entry,
    at2: `0x${entry.at.toString(16)}`,
    monitor: entry.monitor,
    cabinet: entry.cabinet,
    idBlock: Array.from({ length: GLOBAL_ID_BYTES }, (_, i) => state.global.read8(GLOBAL_ID_BLOCK + i)),
    value: 0,
  };
}

/**
 * `0x80046624`: sixteen bytes from the caller's buffer into NVRAM 0x00-0x0F.
 *
 *   80046624  addic r4,r3,-1                    ; r4 = the caller's buffer - 1
 *   80046628  li r3,0x7D020000 / 80046630 addic r3,r3,-1   ; r3 = NVRAM - 1
 *   8004662c  li r0,0x10 / mtspr ctr,r0
 *   80046638  lbzu r0,0x0001(r4) / 8004663c stbu r0,0x0001(r3)   ; sixteen bytes
 *   80046640  bdnz 0x80046638                   ; then blr
 *
 * A plain copy: nothing here recomputes the checksum at +0x0E, so the bytes written are exactly
 * the bytes supplied. A wrong ID is therefore not repaired - `verifyGameId` rejects it and the
 * boot's gate hangs at `0x800A7020`.
 */
export function writeGameId(bus, bytes) {
  if (bytes.length !== GAME_ID_BYTES) {
    throw new RangeError(`game ID is ${bytes.length} bytes, 0x80046624 writes ${GAME_ID_BYTES}`);
  }
  for (let i = 0; i < GAME_ID_BYTES; i += 1) {
    bus.write8(TIMEKEEPER.base + GAME_ID_NVRAM_OFFSET + i, bytes[i] & 0xff);
  }
  return { at: '0x80046624', nvram: '0x7d020000', bytes: GAME_ID_BYTES };
}

/**
 * `0x800A6E70` -> `0x800A6E78`: the tail of the service-mode ID install.
 *
 *   800a6e70  bl 0x80046624                    ; write the 16 bytes to NVRAM 0x00
 *   800a6e74  addic r3,r1,0x008E                ; the same buffer again
 *   800a6e78  bl 0x800531F4                     ; and match it
 *
 * The buffer is the 16-byte reply to a JVS read (`0x800A79A0`, command 0x71, 16 bytes at
 * r1+0x8E) made a few instructions earlier - so the ID a cabinet installs is the one its JVS
 * device reports, not something the game invents. The port takes those bytes as a parameter.
 *
 * The whole routine is only reached from `0x800021DC`: when the JVS bring-up at `0x800A7A8C`
 * returns -1, the boot runs `0x800A6CB4` (format the NVRAM with a pattern via `0x80046850`,
 * read the ID, write it, match it) and then hangs at `0x800021EC`. On this cabinet
 * `0x800021D4` branched away - the JVS came up - so this path never ran here; the port keeps
 * it callable and checks it against the fixture image instead of running it at boot.
 */
export function installGameId(bus, state, bytes) {
  const write = writeGameId(bus, bytes);
  const match = matchCabinetTable(bytes, state);
  return { at: '0x800a6e78', write, match, idMatches: match.value === 0, readBack: readGameId(bus) };
}

/**
 * The three calls the machine makes in order, as one stage: `0x800465F0` (read), `0x800466F4`
 * (verify) and `0x800531F4` (match).
 *
 * `0x800A6FE8` is the caller: it reads the signature, validates it, hangs in `udelay(0x4C4B40)` when
 * the checksum fails (`0x800A7020` is an unconditional branch to itself), and only then matches the
 * table. The port keeps the order and reports the checksum, because "the fixture's ID is valid" is a
 * fact from the same image the machine runs, not an assumption.
 */
export function checkGameId(bus, state) {
  const id = readGameId(bus);
  const checksum = verifyGameId(id);
  const match = checksum.valid ? matchCabinetTable(id, state) : null;
  const hex = Array.from(id, (byte) => byte.toString(16).toUpperCase().padStart(2, '0')).join('');
  return {
    at: '0x800a6fe8',
    read: '0x800465f0',
    verify: '0x800466f4',
    match: '0x800531f4',
    id: hex,
    checksum,
    halted: !checksum.valid,
    table: match,
    monitor: state.global.read8(GLOBAL_MONITOR),
    cabinet: state.global.read8(GLOBAL_CABINET),
    index: state.global.read8(GLOBAL_TABLE_INDEX),
    unported: [
      '0x800a79a0: the JVS read (command 0x71, 16 bytes) that fills the buffer 0x800A6E78 matches - the port takes those bytes as its argument instead of modelling the device',
      '0x800a7a8c: the JVS bring-up that decides whether the install path runs at all (0x800021D4 branches away on this cabinet)',
      '0x8004c414 / 0x80046850: the NVRAM pattern test and the display-timing stores the install path reaches',
      '0x80054764 / 0x80054524 / 0x80045f3c: the console text the install path prints around the check',
    ],
  };
}
