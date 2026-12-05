/**
 * The last three init calls: `0x8000228C` -> `0x8004FAF4`, `0x80002290` -> `0x800506D8` and
 * `0x8000229C` -> `0x80001158`.
 *
 * None of them touches a device. Two clear RAM the port does not carry, and the third is two
 * instructions with no effect at all - so what is portable is the writes' addresses and values,
 * and that is what each returns and what `verify-console` compares against the machine.
 *
 * ### `0x8004FAF4` - the object table
 *
 *  8004faf4  lwz   r0,0x0570(r2)          r0 = [r2+0x570] = 0x80300A3C (probe 95, frame 500)
 *  8004faf8  lwz   r3,0x0574(r2)          r3 = [r2+0x574] = 0x80300B5C
 *  8004fafc  addic r4,r0,-8               r4 = the table - 8
 *  8004fb00  stw   r0,0x0000(r3)           head <- the table's first record
 *  8004fb04  li    r0,6 / 8004fb08 mtspr ctr,r0
 *  8004fb10  stw   r0(0),0x002C(r4)        then
 *  8004fb14  stwu  r0,0x0030(r4)             two words per record, four bytes later
 *  8004fb18  bdnz  0x8004FB10               six records, 0x30 bytes apart
 *
 * So twelve words are zeroed at `table + 0x24 + 0x30*i` and `+ 0x28 + 0x30*i` (i = 0..5), and the
 * head word at `0x80300B5C` becomes the table's own address - a head pointing at the first
 * record, which is what an emptied list looks like. Probe 95 reads exactly that (`tail[0] =
 * 0x80300A3C` at frames 600, 620 and 700); the twelve words were already zero at frame 500, so
 * the probe cannot show them changing, only where they are.
 *
 * Its other caller in the image is `0x800895DC`, so the game resets the list too, not just the boot.
 *
 * ### `0x800506D8` - the game-state bytes
 *
 *  800506d8  li    r0,4 / 800506dc mtspr ctr,r0
 *  800506e0  lwz   r5,0x058C(r2)          r5 = 0x80300B6C
 *  800506ec  sth   r0(0),0x0120(global)
 *  800506f0  stb   r0,0x0114(global) / stb r0,0x0115(global)
 *  800506f8  stb   r0,0x011C(global) .. 0x011F(global)      the four flag bytes
 *  80050708  lwz   r3,0x0590(r2)          r3 = 0x80300B74
 *  80050710  stw   r0,0x0000(r3)           0x80300B74 <- 0
 *  80050714  li    r3,0xFF / 80050718 stbu r3,0x0001(r4)    0x80300B70..0x80300B73 <- 0xFF
 *  80050720  stw   r0,0x0000(r5)           0x80300B6C <- 0
 *
 * Two callers in the frame code (`0x800890A4` and `0x80089104`) besides the boot, and the image
 * also has getters for the same bytes - `0x8004FB50` reads `global+0x114` signed and `0x8004FB70`
 * counts the set bits of `global+0x11F` up to 4 - so these are flag bytes and a status block, not
 * a counter of bytes somewhere. What the flags *mean* is not established and is not claimed here.
 *
 * Probe 95 places it between frames 580 and 600: the block at `0x80300B6C` reads
 * `00000000 FFFFFFFF` at frames 600, 620 and 700. The global byte at `+0x115` reads `01` at frame
 * 600, though - the frame code writes it in the same window - which is why the check compares this
 * routine's writes and not the boot's end state.
 *
 * ### `0x80001158` - `isync`
 *
 *  80001158  isync
 *  8000115c  blr
 *
 * An instruction-stream barrier with no bus effect and no RAM write. The port has no instruction
 * cache to synchronise, so there is nothing to model; the step exists so the call list is complete.
 */

/** `[r2+0x570]` and `[r2+0x574]`: the table and its head, as probe 95 reads them at frame 500. */
export const OBJECT_TABLE = Object.freeze({
  first: 0x80300a3c,
  head: 0x80300b5c,
  records: 6,
  stride: 0x30,
  /** The two words each record starts with, relative to the record's own address. */
  words: Object.freeze([0x24, 0x28]),
});

/** `[r2+0x58C]`, `[r2+0x590]` and the global bytes `0x800506D8` clears. */
export const GAME_STATE = Object.freeze({
  bytes: Object.freeze([0x114, 0x115]),
  flags: Object.freeze([0x11c, 0x11d, 0x11e, 0x11f]),
  counter: 0x120,
  block: 0x80300b6c,
  /** The four bytes after the block's word: `stbu r3,0x0001(r4)` with r4 = block + 3. */
  blockOnes: 0x80300b70,
  slot: 0x80300b74,
});

export function clearObjectTable(table = OBJECT_TABLE) {
  const writes = [{ address: table.head, width: 4, value: table.first }];
  for (let record = 0; record < table.records; record += 1) {
    for (const at of table.words) {
      writes.push({ address: table.first + record * table.stride + at, width: 4, value: 0 });
    }
  }
  return {
    at: '0x8004faf4',
    head: { address: table.head, value: table.first },
    records: table.records,
    stride: table.stride,
    writes,
    unported: [
      '0x80300A3C and 0x80300B5C: the object table and its head - the port carries no storage for that RAM, so the routine returns the writes instead of leaving state a caller can read back',
      '0x800895DC: the frame code calls this too, so the reset is not the boot\'s alone',
    ],
  };
}

export function resetGameState(state, layout = GAME_STATE) {
  const global = [];
  for (const at of layout.bytes) {
    state.global.write8(at, 0);
    global.push({ address: at, width: 1, value: 0 });
  }
  for (const at of layout.flags) {
    state.global.write8(at, 0);
    global.push({ address: at, width: 1, value: 0 });
  }
  state.global.write16(layout.counter, 0);
  global.push({ address: layout.counter, width: 2, value: 0 });

  const block = new Uint8Array(8);
  for (let i = 0; i < 4; i += 1) block[4 + i] = 0xff;
  return {
    at: '0x800506d8',
    global,
    block: { address: layout.block, bytes: Array.from(block) },
    ones: { address: layout.blockOnes, bytes: [0xff, 0xff, 0xff, 0xff] },
    slot: { address: layout.slot, value: 0 },
    unported: [
      '0x80300B6C, 0x80300B70 and 0x80300B74: the status block and the slot - the port carries no storage for that RAM, so the routine returns the writes instead of leaving state a caller can read back',
      '0x800890A4 / 0x80089104: the frame code calls this too, and probe 95 already reads global+0x115 = 0x01 at frame 600, so the clear is not the boot\'s end state',
    ],
  };
}

export function synchroniseInstructionStream() {
  return {
    at: '0x80001158',
    instructions: 2,
    busWrites: 0,
    unported: [],
  };
}
