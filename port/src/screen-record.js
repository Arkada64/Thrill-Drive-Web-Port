/**
 * The screen record: `0x8004E2D4`, the init call at `0x80002254`.
 *
 * The call site is six bytes of the global block and nothing else:
 *
 *   8000223c  lbz  r3,0x60(r30)     ; r30 = [r2+4], the global block
 *   80002240  lbz  r4,0x61(r30)
 *   80002244  lbz  r5,0x62(r30)
 *   80002248  lbz  r6,0x63(r30)
 *   8000224c  lbz  r7,0x64(r30)
 *   80002250  lbz  r8,0x65(r30)
 *   80002254  bl   0x8004E2D4
 *
 * **It touches no hardware.** The whole routine is RAM stores into the 0x28-byte record at
 * `[r2+0x564]`, which in the dump points at `0x803009FC` (`[r2+0x564]` lives at `0x80247AA4+0x564`,
 * `r2 = 0x80247AA4` from the slot at `0x80247AB0` that holds the 2D config pointer `0x80250354`).
 * Nothing in it reaches a device window: no K001604 register, no palette, no CG register. Its only
 * inputs are the six bytes above and the pair table below.
 *
 * The routine in full:
 *
 *   8004e2d4  cmpi r3,0                   ; arg1 = global+0x60
 *   8004e2e0  lwz  r3,0x564(r2)           ; r3 = the record
 *   8004e2e8  beq  0x8004E2F4             ; arg1 == 0 -> fill it
 *   8004e2ec  stb  r4,0x2(r3)             ; else: record+2 = 0, return
 *   8004e2f0  blr
 *   8004e2f4  cmpi r0,0                   ; r0 = arg3 & 0xFF
 *   8004e2f8  cmp  cr7,r7,r8              ; arg5 vs arg6
 *   8004e2fc  stb  r5,0x2(r3)             ; record+2 = arg3
 *   8004e304  bne  cr1,0x8004E328         ; arg2 != 1 -> both flags 0
 *   8004e30c  stb  r4,0x0(r3)             ; record+0 = 1
 *   8004e314  bne  cr7,0x8004E320         ; arg5 != arg6 -> +1 = 0
 *   8004e318  stb  r4,0x1(r3)             ; record+1 = 1
 *   8004e328  stb  r4,0x1(r3) / stb r4,0x0(r3)   ; the arg2 != 1 path, r4 = 0
 *   8004e338  stb  r6,0x3(r3)             ; record+3 = arg4
 *   8004e33c  stb  r4,0x4(r3)             ; record+4 = 0
 *   8004e340  stb  r4,0x14(r3)            ; record+0x14 = 0
 *   8004e368  stb  r5,0x3(r3)             ; only when arg4 == 0: record+3 = arg3
 *   8004e36c  (ctr = 2, r10 = 0, 1)
 *   8004e370  stb  r4,0x11(r11)           ; record+6 / +0x16 = 0
 *   8004e374  stbu r4,0x10(r11)           ; r11 = record+5 / +0x15, store 0 there
 *   8004e378  stb  r0,0x7(r11)            ; +0x0C / +0x1C = 0xFF
 *   8004e37c  stb  r0,0x8(r11)            ; +0x0D / +0x1D = 0xFF
 *   8004e384  r3 = (r10 == 0) ? arg5 : arg6
 *   8004e390  stb  r3,0x2(r11)            ; +7 / +0x17 = that value
 *   8004e394  rlwinm r3,r3,1,0x1FE        ; index = value * 2
 *   8004e398  lbzx r5,r6,r3               ; table[1 + index]
 *   8004e39c  lbzx r3,r9,r3               ; table[index]
 *   8004e3a0  stb  r0,0x9(r11)            ; +0x0E / +0x1E = 0xFF
 *   8004e3a4  stb  r0,0xB(r11)            ; +0x10 / +0x20 = 0xFF
 *   8004e3a8  stb  r0,0xC(r11)            ; +0x11 / +0x21 = 0xFF
 *   8004e3ac  stb  r4,0xD(r11)            ; +0x12 / +0x22 = 0
 *   8004e3b0  stb  r4,0xE(r11)            ; +0x13 / +0x23 = 0
 *   8004e3b8  stb  r5,0x4(r11)            ; +9 / +0x19 = table[1 + index]
 *   8004e3bc  stb  r3,0x3(r11)            ; +8 / +0x18 = table[index]
 *   8004e3c0  bdnz 0x8004E36C
 *
 * So the record is five header bytes (`+0..+4`) and two 0x10-byte entries at `+5` and `+0x15`. Each
 * entry carries the same five fields - a value and a pair from the table, two `0xFF` markers, two
 * zeros - and leaves its six bytes at `+0x0A`/`+0x0B` and `+0x1A`/`+0x1B` untouched, which the ROM
 * never writes. The two `0xFF` triples per entry are the only thing that distinguishes a filled
 * record from the zeroed one, which is what makes the frame 420 dump readable at all: it shows the
 * record all zeros, so at the dumped frame the record holds no fill.
 *
 * The table `[r2+0x568]` = `0x8017DCE0` is 32 bytes of 16 pairs, descending:
 *
 *   10 01 0F 01 0E 01 0D 01 0C 01 0B 01 0A 01 09 01 08 01 07 01 06 01 05 01 04 01 03 01 02 01 01 01
 *
 * i.e. `table[2v] = 0x10 - v`, `table[2v+1] = 1` for `v = 0..15`. It is stored as the measured bytes
 * rather than that formula, since the formula is an observation about them and not the data.
 *
 * What the record is *for* is not established here: its readers are all in the `0x8004D000-0x8004E400`
 * block (the first is `0x8004D2F8`, which branches on `record+0` and reads `record+8` and
 * `global+0x64`), and none of them was followed far enough to name the effect. The port fills the
 * record and stops there rather than guessing at a meaning.
 */

/** Where `[r2+0x564]` points, from the 4 MB dump: the slot is at `0x80247AA4 + 0x564`. */
export const SCREEN_RECORD_ADDRESS = 0x803009fc;

/** The record's size as the routine leaves it: two 0x10-byte entries after a 5-byte header. */
export const SCREEN_RECORD_BYTES = 0x28;

/** `[r2+0x568]`, the pair table the two entries index. */
export const PRIORITY_TABLE_ADDRESS = 0x8017dce0;

/** Those 32 bytes, read from the dump. */
export const PRIORITY_TABLE = Uint8Array.from([
  0x10, 0x01, 0x0f, 0x01, 0x0e, 0x01, 0x0d, 0x01, 0x0c, 0x01, 0x0b, 0x01, 0x0a, 0x01, 0x09, 0x01,
  0x08, 0x01, 0x07, 0x01, 0x06, 0x01, 0x05, 0x01, 0x04, 0x01, 0x03, 0x01, 0x02, 0x01, 0x01, 0x01,
]);

/**
 * `0x8004E2D4`. The six bytes are the arguments in order; `enabled` is `arg1` (`global+0x60`), and
 * the record is left exactly as the ROM leaves it - the port does not clear bytes the routine never
 * writes, so a call with the same arguments produces the same 40 bytes.
 */
export function fillScreenRecord(record, args, table = PRIORITY_TABLE) {
  const set = (offset, value) => {
    record[offset] = value & 0xff;
  };
  const { enabled, mode, arg3, arg4, first, second } = args;

  // 8004E2EC: the disabled path writes one byte and returns.
  if (enabled !== 0) {
    set(0x02, 0);
    return {
      address: SCREEN_RECORD_ADDRESS,
      args: { ...args },
      disabled: true,
      filled: false,
      bytes: Array.from(record),
      entries: [],
    };
  }

  set(0x02, arg3);
  if (mode === 1) {
    set(0x00, 1);
    set(0x01, first === second ? 1 : 0);
  } else {
    set(0x01, 0);
    set(0x00, 0);
  }
  set(0x03, arg4);
  set(0x04, 0);
  set(0x14, 0);
  // 8004E364: arg4 == 0 re-stores arg3 over the byte just written.
  if (arg4 === 0) set(0x03, arg3);

  const entries = [];
  for (let i = 0; i < 2; i += 1) {
    const base = 0x05 + i * 0x10;
    const value = i === 0 ? first : second;
    set(base + 1, 0);
    set(base, 0);
    set(base + 7, 0xff);
    set(base + 8, 0xff);
    set(base + 2, value);
    const index = (value << 1) & 0x1fe;
    set(base + 9, 0xff);
    set(base + 0x0b, 0xff);
    set(base + 0x0c, 0xff);
    set(base + 0x0d, 0);
    set(base + 0x0e, 0);
    set(base + 4, table[index + 1] ?? 0);
    set(base + 3, table[index] ?? 0);
    entries.push({
      at: base,
      value,
      tableIndex: index,
      pair: [table[index] ?? 0, table[index + 1] ?? 0],
    });
  }

  return {
    address: SCREEN_RECORD_ADDRESS,
    args: { ...args },
    disabled: false,
    filled: true,
    bytes: Array.from(record),
    entries,
    unported: [
      'what the record feeds: readers 0x8004D2F8 onward read it but were not followed to a device',
    ],
  };
}
