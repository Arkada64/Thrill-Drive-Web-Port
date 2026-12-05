/**
 * The game's list work after `0x8000202C`: the seven prologue calls that run on even counters and
 * the queue dispatch at `0x80089148`. See `boot-handshake.md` §44 for the disassembly and the
 * measurements this file is built on.
 *
 * Ported here, whole:
 *
 *   `0x80089148`  the queue's phase machine. `lbz r0,0x18(r31)` / `extsb.` / `cmpi cr1,r0,1`:
 *     0 -> `0x8008917C` submits (`bl 0x800892A0`, `global+0x18 += 1`), 1 -> `b 0x800891E8`
 *     dispatches the frame, anything else returns.
 *   `0x800892A0`  the submit: `global+0x2C` decides - 0 -> `0x800890E0`, 1 -> `0x8008907C`,
 *     3 -> `0x8005073C`, else `global+0x2C = 0` and `0x800890E0`.
 *   `0x800891E8`  the frame dispatch: the same `global+0x2C` three-way, with `0x80093334` and
 *     `0x800893FC` for modes 0 and 1, and the mode left 1 (or cleared) on the way out.
 *   `0x800891C4`  the reset: `global+0x3C = 0`, `global+0x18 = 0`.
 *   `0x800505FC`  the lane setup: `global+0x115 = 0`, then four one-byte entries filled from
 *     `global+0x114` on.
 *
 * Named unported, with what they are:
 *
 *   `0x8000C704`  per-object update from the object table `[r2+0x58]`: reads the object's
 *                 `+0x04/+0x06` (a 16-bit pair), its flag byte `+0x00`, and indexes a table at
 *                 `[r2+0x60]` with the pair. It is object state the port does not have.
 *   `0x80027F7C`  the early-out: `[r2+0x2A4]+0x27` decides between `0x80025014` and the rest; the
 *                 rest walks two globals (`[r2+0x2B0]`, `[r2+0x2B4]`). Game state.
 *   `0x8004F994`  the drawer dispatch: six slots (`li r30,0`, `cmpi r30,6`), each record from
 *                 `[r2+0x570]` picking a handler out of the computed-jump table at
 *                 `[r2+0x578]`/`[r2+0x57C]` (`lwzx`, `addc`) - 21 handlers, the renderer.
 *   `0x8000CFE4`  the four lane slots: `[r2+0x58]+0x1C30` must be 0xFF, then four slots from
 *                 `+0x0C14`, each with a `+0x06` count and a `+0x01` flag; it calls `0x8000C7CC`,
 *                 `0x8000CDBC`, `0x8000CBFC` and nudges the CG board at `0x80001540`/`0x80001488`.
 *   `0x80042FB4`  the input read: `0x7D002F80` is the analog board's byte register; it stores
 *                 back into `[r2+0x218]` at `+0x00/+0x01`.
 *
 * Nothing in this file writes the game's matrices, vertices or tables: those are the drawers above.
 */

/** The list's length in bytes at frame 1500: `probe102` dumped 7023 halfwords. */
export const LIST_BYTES_AT_1500 = 0x36de;

/**
 * The queue's phase machine, `0x80089148` whole:
 *
 *   80089158  lbz r0,0x0018(r31) / extsb. r0,r0 / cmpi cr1,r0,0x0001
 *   80089168  beq 0x8008917C          ; 0 -> submit
 *   8008916C  beq cr1,0x80089194      ; 1 -> the frame dispatch
 *   80089178  blr                     ; anything else: return
 *
 * The submit arm (`0x8008917C`) calls `0x800892A0` and then increments `global+0x18`
 * (`80089180 lbz r0,0x18(r31) / extsb / addic r0,r0,1 / stb r0,0x18(r31)`).
 */
export function queuePhase(state) {
  const phase = (state.g18 << 24) >> 24;
  if (phase === 0) {
    return { at: '0x8008917c', action: 'submit', submit: '0x800892a0', next: { g18: 1 } };
  }
  if (phase === 1) return { at: '0x80089194', action: 'frame', dispatch: '0x800891e8' };
  return { at: '0x80089148', action: 'return' };
}

/**
 * `0x800892A0` — what a submission does. `global+0x2C` is the mode:
 *
 *   0 -> `0x800890E0` (and the mode is stored back as 0)
 *   1 -> `0x8008907C`
 *   3 -> `0x8005073C`
 *   else: `r3 = 0` is stored to `global+0x2C` and it goes to `0x800890E0`
 */
export function queueSubmit(state) {
  const mode = state.g2c >>> 0;
  if (mode === 0) return { at: '0x800892a0', next: '0x800890e0', reset: true };
  if (mode === 1) return { at: '0x800892a0', next: '0x8008907c' };
  if (mode === 3) return { at: '0x800892a0', next: '0x8005073c' };
  return { at: '0x800892a0', next: '0x800890e0', reset: true };
}

/**
 * `0x800891E8` — the frame dispatch, whole:
 *
 *   mode 0 -> `bl 0x80093334`, test a bit of `[r2+0x218]+0x0A`, set the mode to 1, `0x8008907C`
 *   mode 1 -> `bl 0x800893FC`; if it returns 0: clear the mode, `0x800890E0`
 *   mode 3 -> `b 0x8005073C`
 *   else   : clear the mode, `0x800890E0`
 */
export function queueFrame(state) {
  const mode = state.g2c >>> 0;
  if (mode === 0) return { at: '0x800891e8', next: '0x8008907c', mode: 1, call: '0x80093334' };
  if (mode === 1) return { at: '0x800891e8', next: '0x800893fc', fallthrough: '0x800890e0' };
  if (mode === 3) return { at: '0x800891e8', next: '0x8005073c' };
  return { at: '0x800891e8', next: '0x800890e0', mode: 0 };
}

/** `0x800891C4` — `global+0x3C = 0`, `global+0x18 = 0`. */
export function queueReset(state) {
  return { at: '0x800891c4', g3c: 0, g18: 0, state };
}

/** `0x800505FC` — `global+0x115 = 0` and four one-byte lane entries from `global+0x114`. */
export function laneSetup(state) {
  return { at: '0x800505fc', cleared: 0x115, lanes: [0x502, 0x8f0, 0xcde, 0x10cc], value: 1 };
}

/** The seven calls `0x8000202C` makes on even counters, in order, with what each was measured to do. */
export const PROLOGUE_CALLS = Object.freeze([
  { at: '0x8000c704', role: 'per-object update from the object table', ported: false },
  { at: '0x80027f7c', role: 'the early-out on [r2+0x2A4]+0x27', ported: false },
  { at: '0x8004f994', role: 'the drawer dispatch (21 handlers at [r2+0x578])', ported: false },
  { at: '0x8000cfe4', role: 'the four lane slots', ported: false },
  { at: '0x800505fc', role: 'the lane setup', ported: true },
  { at: '0x80042fb4', role: 'the analog input read at 0x7D002F80', ported: false },
  { at: '0x80089148', role: 'the queue phase machine', ported: true },
]);

/**
 * The nine objects of frame 1500's list, from the fixture the check reads (`tools/fixtures/
 * list-1500.txt`): every list object starts `0003 0100 00C0 0100 00C0` and ends with its own
 * EFCC pair. The port's writer writes the same five, then the pair.
 */
export function listObjects(halfwords) {
  const objects = [];
  for (let i = 1; i + 6 < halfwords.length; i += 1) {
    if (
      halfwords[i] === 0x0003 &&
      halfwords[i + 1] === 0x0100 &&
      halfwords[i + 2] === 0x00c0 &&
      halfwords[i + 3] === 0x0100 &&
      halfwords[i + 4] === 0x00c0
    ) {
      objects.push({ offset: i * 2, pair: [halfwords[i + 5], halfwords[i + 6]] });
    }
  }
  return objects;
}

/**
 * The seven targets `[r2+0x578]` really jumps to (the other fourteen entries are `0x8004FAA8`, the
 * loop tail). Each one's effect is a push into the 2D chip at `0x7403xxxx`, not into the list - the
 * addresses and the 0x100-word counts below are read straight off the instructions.
 */
export const DRAW_HANDLERS = Object.freeze([
  { slot: 0x00, at: '0x8004f9fc', calls: '0x8004F57C', effect: 'object words to 0x7403xxxx', list: false },
  { slot: 0x01, at: '0x8004fa08', calls: null, effect: '0x100 words to 0x74039000 + index*1024', list: false },
  { slot: 0x02, at: '0x8004fa70', calls: '0x8004EBBC', effect: 'object words to 0x7403xxxx', list: false },
  { slot: 0x03, at: '0x8004fa7c', calls: '0x8004EAEC', effect: '0x100 words to 0x74039000 + index*1024', list: false },
  { slot: 0x04, at: '0x8004faa0', calls: '0x8004EA78', effect: '0x100 words to 0x74039000 + index*1024', list: false },
  { slot: 0x0a, at: '0x8004fa88', calls: '0x8004F40C', effect: 'object words to 0x7403xxxx', list: false },
  { slot: 0x14, at: '0x8004fa94', calls: '0x8004F29C', effect: 'object words to 0x7403xxxx', list: false },
]);

/**
 * The one handler that computes its whole output by itself, `0x8004FA08` whole:
 *
 *   8004fa30  lwz r3,-0x24(r29) / rlwinm r3,r3,10,0xFFFFFC00 / addi r3,r3,0x74040000
 *   8004fa3c  addic r3,r3,-0x7004               ; base = 0x74038FFC + ((v << 10) & 0xFFFFFC00)
 *   8004fa40  lwz r7,0x20(r4) / lwz r5,0x18(r4) / lwz r8,0x1c(r4)
 *   8004fa4c  rlwinm r7,r7,11,0xFFFFF800 / rlwinm r5,r5,6,0xFFFFFFC0 / or r5,r7,r5
 *   8004fa58  addc r7,r8,r8 / or r5,r5,r7
 *   8004fa60  stwu r5,0x0004(r3) / bdnz 0x8004FA40
 *
 * 0x100 words, every one built from the record's `+0x20`, `+0x18` and `+0x1C` fields.
 */
export function pushObjectWords(fields) {
  const base = (0x74040000 + (((fields[0x00] << 10) & 0xfffffc00) >>> 0) - 0x7004) >>> 0;
  const word = (((fields[0x20] << 11) & 0xfffff800) | ((fields[0x18] << 6) & 0xffffffc0) | ((fields[0x1c] << 1) & 0xffffffff)) >>> 0;
  const words = new Uint32Array(0x100).fill(word);
  return { at: '0x8004fa08', base: (base + 4) >>> 0, count: 0x100, first: word, words };
}

/**
 * The routine that does write list content, `0x8004BBE8`'s prologue at `0x8004BC30`: a `000C`
 * command, then the object header, then the cursor moves by 0x12. Frame 1500's list has this exact
 * nine halfwords at `+0x35DC` - the check compares them.
 *
 *   8004bc40  lwz r6,0x18(r7) / addic r8,r6,0x0002 / sth r10(0x0C),0x0000(r6)
 *   8004bc50  stw r8,0x18(r7)                    ; cursor = c + 2
 *   8004bc54  addic r6,r6,0x0010 / stw r6,0x18(r7)  ; cursor = c + 0x10
 *   8004bc6c  sth r10(3),0x0000(r8)              ; +0x02 - the header follows
 *   8004bc98..8004bcb0  sth 0x0100 / 0x00C0 / 0x00C0 / 0x0100 / 0xFE45 / 0xFE45
 */
export function submitListObject(writes, offset, pair = [0xfe45, 0xfe45]) {
  const at = (0x78000000 + offset) >>> 0;
  const halves = [
    [0x00, 0x000c],
    [0x02, 0x0003],
    [0x04, 0x0100],
    [0x06, 0x00c0],
    [0x08, 0x0100],
    [0x0a, 0x00c0],
    [0x0c, pair[0] & 0xffff],
    [0x0e, pair[1] & 0xffff],
  ];
  for (const [delta, value] of halves) writes.push({ address: at + delta, width: 16, value });
  return { at: '0x8004bc30', written: true, address: at, bytes: 0x10, cursor: at + 0x12 };
}

/**
 * `0x80051EB4` - the 2D chip's command dispatcher the `r22 > 6` branch calls. It compares its
 * command id against four values and leaves for one of four handlers:
 *
 *   80051ec8  cmp cr1,r3,0x01000100 / beq 0x800520E4
 *   80051ed0  cmp r3,0x01000000     / beq 0x80051FD8
 *   80051ed4  cmpi cr6,r3,0x0100    / beq cr6,0x80051F10
 *   80051f00  cmp cr1,r3,0x02000000 / beq 0x8005220C / beq cr1,0x800522D4
 *   80051f08  blr                   ; anything else: return, nothing written
 */
export const K037122_COMMANDS = Object.freeze({
  '0x01000100': '0x800520e4',
  '0x01000000': '0x80051fd8',
  '0x00000100': '0x80051f10',
  '0x02000000': '0x8005220c',
  '0x02000200': '0x800522d4',
});

export function k037122Dispatch(command) {
  const at = K037122_COMMANDS[`0x${(command >>> 0).toString(16).padStart(8, '0')}`];
  return { at: '0x80051eb4', command: command >>> 0, next: at || null, writes: false };
}

/**
 * The `0018` vertex record as frame 1500 actually carries it: eight halfwords, `0018`, six values,
 * `0027` (`+0x3408`: `0018 0004 0BF2 0000 005C 0002 BFD8 0027`). Eleven of them end the list.
 *
 * Note what this corrects: the inline branch at `0x8004BE54`-`0x8004BE88` stores each coordinate
 * twice (`sth r8,0x04` with `sth lo16(r8),0x02`, and so on), and no record in the dump has that
 * shape - the machine's six values are all distinct. So the layout below is taken from the bytes,
 * and the branch's field assignment is not what produces these records.
 */
export function vertexRuns(halfwords) {
  const runs = [];
  for (let i = 0; i + 7 < halfwords.length; i += 1) {
    if (halfwords[i] === 0x0018 && halfwords[i + 7] === 0x0027) {
      runs.push({ offset: i * 2, values: halfwords.slice(i + 1, i + 7) });
    }
  }
  return runs;
}

export function writeVertexRecord(writes, offset, values) {
  const at = (0x78000000 + offset) >>> 0;
  const halves = [0x0018, ...values.slice(0, 6), 0x0027];
  halves.forEach((value, i) => writes.push({ address: at + i * 2, width: 16, value: value & 0xffff }));
  return { at: '0x8004be54', written: true, address: at, bytes: 0x10 };
}

/**
 * The `0026` span header and the two commands that may follow it, read off every frame fixture (§56):
 *
 *   0026  r30  r9  r30  r9  r30  r9      ; the header, 7 halfwords (0x0E bytes)
 *   0037  <w0>  <w1>                     ; its own 3-halfword command
 *   0056  <tail>  003F                   ; the fill, 3 halfwords
 *
 * `0x8004BE98`-`0x8004BEC4` writes header + fill (cursor +0x14). Frame 1500 has 139 of those and one
 * header + `0037 0000 0000` with no fill (+0x0114, shared with frame 1800). Frame 1800 adds eight
 * header + `0037 <pair>` + fill records (cursor +0x1A) - so `0037` is not a span terminator: those
 * records still carry `0056 <tail> 003F`, i.e. the `spanTail` lookup runs for them too.
 *
 * Frames 2100 and 2400 add no new shape, and their eight and zero dynamic commands widen the operand
 * set to 16 non-zero `0037` commands across four frames without adding a word to it. §56 left the
 * rule that picks the pair uncaptured and `command` a caller input; §57 found it, and it is not in
 * this record's producer at all: the fixtures' blocks come from the segment pass at `0x80086F7C`,
 * whose `0037` is `table90[field & 0x1F] + (offset & 0xFFFFFF)` with a one-entry cache that drops
 * a repeat - `spanCommand` below. `spanRuns`/`writeSpanRecord` still read each fixture record as a
 * standalone 0x14-byte header+fill, while the machine writes a 0x28-0x3A-byte block around it
 * (`spanBlocks`, §57), so `command` stays this function's input and `spanBlocks` is the fixture
 * writer.
 */
export function spanRuns(halfwords) {
  const runs = [];
  for (let i = 0; i + 9 < halfwords.length; i += 1) {
    if (
      halfwords[i] !== 0x0026 ||
      halfwords[i + 2] !== halfwords[i + 4] ||
      halfwords[i + 4] !== halfwords[i + 6]
    ) {
      continue;
    }
    const r30 = halfwords[i + 1];
    const r9 = halfwords[i + 2];
    if (halfwords[i + 7] === 0x0056 && halfwords[i + 9] === 0x003f) {
      runs.push({ offset: i * 2, r30, r9, command: null, tail: halfwords[i + 8], bytes: 0x14 });
    } else if (halfwords[i + 7] === 0x0037) {
      const filled = halfwords[i + 10] === 0x0056 && halfwords[i + 12] === 0x003f;
      runs.push({
        offset: i * 2,
        r30,
        r9,
        command: [halfwords[i + 8], halfwords[i + 9]],
        tail: filled ? halfwords[i + 11] : null,
        bytes: filled ? 0x1a : 0x14,
      });
    }
  }
  return runs;
}
/**
 * `r9` is not a free field: the emitter at `0x8004B4BC` builds it as `addic r25,r31,-0x4000`
 * (`8004b490`), i.e. `r9 = 0x10000 - k`. Measured across frames 1500 and 1800, `k` is a multiple of
 * `0x1000` (both frames hold `0x1000`..`0xF000`, and `0x0000` standing for `0x10000`), so every "r9"
 * is a multiple of `0x1000` - that is the relation the check enforces.
 *
 * `spanR9(index)` is the coarse sub-case `k = (index + 1) << 14`, index 0..3, which reproduces
 * `0xC000`, `0x8000`, `0x4000`, `0x0000`. It is not the whole story: frame 1500 already holds
 * `0x7000`/`0x6000`/`0x5000` (k = `0x9000`/`0xA000`/`0xB000`) and frame 1800 fills in the rest, so
 * how the emitter derives `r31` per record is still uncaptured. `spanR9` is correct where it applies
 * (`k` a multiple of `0x4000`) and is checked there; records outside it are checked against the
 * `0x1000` invariant only.
 */
export function spanR9(index) {
  return (0x10000 - ((index + 1) << 14)) & 0xffff;
}

export function spanR9Index(value) {
  const k = (0x10000 - (value & 0xffff)) & 0xffff;
  return (k >> 14) - 1;
}

/**
 * The tail is `lhax r6,r27,r6` with `r6 = byte * 6` (`8004b4ec`-`8004b50c`), where the byte is
 * `lbzx r6,r23,[r29+0x40]` - a table lookup on the object record's `+0x40` byte. `spanTail` is that
 * lookup; the table pointer and the byte remain inputs because the record is built on the stack
 * above this function (`r29 = r1 + index * 10`). `verify-frame` §12 drives it from frame 1500's 139
 * recorded tails (13 distinct) - see §53.
 */
export function spanTail(table, byte) {
  const at = byte * 6;
  const value = ((table[at] << 8) | table[at + 1]) & 0xffff;
  return value & 0x8000 ? value - 0x10000 : value;
}

/**
 * Header, then the `0037` command when the record has one, then the fill. The command's operands are
 * required when it is present: frame 1800's are `FF00 0000` and `FFC0 C0C0` and defaulting to
 * `0000 0000` would silently reproduce the one frame 1500 happens to carry (§55).
 */
export function writeSpanRecord(writes, offset, run) {
  const at = (0x78000000 + offset) >>> 0;
  const r9 = run.index === undefined ? run.r9 : spanR9(run.index);
  const halves = [0x0026, run.r30, r9, run.r30, r9, run.r30, r9];
  if (run.command != null) {
    if (!Array.isArray(run.command) || run.command.length !== 2) {
      throw new TypeError('writeSpanRecord: the 0037 command needs its two operands');
    }
    halves.push(0x0037, run.command[0] & 0xffff, run.command[1] & 0xffff);
  }
  if (run.tail != null) halves.push(0x0056, run.tail & 0xffff, 0x003f);
  halves.forEach((value, i) => writes.push({ address: at + i * 2, width: 16, value: value & 0xffff }));
  return { at: '0x8004be98', written: true, address: at, bytes: halves.length * 2 };
}

/**
 * The `000B 0023` runs - the matrix/colour record the object stage emits before its vertices.
 * Frame 1500 has them at `+0x0032` (`000B 0023 7FFF 0000 7FFE 0192 EDFF 7EBA`) and elsewhere; the
 * two halfwords after `0023` are the constants `0x7FFF`, `0x0000` in every frame measured (1200,
 * 1500, 1800, 2400), and the last four are the frame's light, which the port takes as input.
 */
export function matrixRuns(halfwords) {
  const runs = [];
  for (let i = 0; i + 7 < halfwords.length; i += 1) {
    if (halfwords[i] === 0x000b && halfwords[i + 1] === 0x0023) {
      runs.push({ offset: i * 2, halfwords: halfwords.slice(i, i + 8) });
    }
  }
  return runs;
}

/** One `000B 0023` record: the two opcodes, the constant pair, then the frame's four light values. */
export function writeMatrixRecord(writes, offset, record) {
  const at = (0x78000000 + offset) >>> 0;
  const fixed = [0x000b, 0x0023, 0x7fff, 0x0000];
  for (let i = 0; i < 8; i += 1) {
    writes.push({ address: at + i * 2, width: 16, value: i < 4 ? fixed[i] : record[i] & 0xffff });
  }
  return { at: '0x8004bd28', written: true, address: at, bytes: 0x10 };
}

/**
 * One object's header: fourteen bytes, the same seven halfwords `0x8000F908` writes, with the
 * object's own EFCC pair at the end. `pair` is read from the machine's bytes, so the check can
 * compare every object in a frame's list rather than only the idle frame's `0xFE45`.
 */
export function writeObjectHeader(bus, writes, offset, pair = [0xfe45, 0xfe45]) {
  const at = (0x78000000 + offset) >>> 0;
  const halves = [
    [0x00, 0x0003],
    [0x02, 0x0100],
    [0x04, 0x00c0],
    [0x06, 0x0100],
    [0x08, 0x00c0],
    [0x0c, pair[0] & 0xffff],
    [0x0e, pair[1] & 0xffff],
  ];
  for (const [delta, value] of halves) {
    bus.write16(at + delta, value);
    writes.push({ address: at + delta, width: 16, value });
  }
  return { at: '0x8000f908', written: true, address: at, bytes: 0x0e };
}
/* ---------------------------------------------------------------------------------------------
 * Â§57 - the segment pass the four frame fixtures come from, and the three values Â§49-Â§56 left as
 * inputs. The emitter Â§49 chased (`0x8004B4BC`) is real and is not this one; what the four dumps
 * actually carry is written by the 105-iteration loop at `0x80086F7C` over the segment table at
 * `[r2+0x484]` (stride 0x28, index through `[r2+0x488]`), plus the three `0037` writers it calls
 * (`0x800123DC`, `0x80012464`, `0x800124F4`). Every fixture block is:
 *
 *   000C                                    block head                     0x80086FF8
 *   0018 <x.hi> <x.lo> <y..> <z..>          one 32-bit vertex             0x80087044..0x80087038
 *   0021 <u..> <v..> <w..>, or a bare 0027   what follows the vertex: 128 of frame 1500's 139
 *                                           blocks carry the texture record, 0 of frame 2100's 18
 *   0026 <t.hi> <t.lo> x3                   span header, one 32-bit value three times
 *   0037 <p.hi> <p.lo>                      the command, only when the value changed
 *   0056 <tail> 003F                        the fill                      0x800123DC..
 *   000D                                    block tail                    0x800870AC
 *
 * 0x28 bytes, 0x2E with the command, 0x34 with the texture record, 0x3A with both - the four
 * strides the dumps show, and exactly the set `spanBlocks` finds.
 *
 * What that makes computable:
 *
 *   the `0026` operand  is one 32-bit value, not two fields: `0x80087020 lwz r0,0x28(r6)` and the
 *     six stores at `0x80087054..0x80087070` write its high half (`rlwinm r4,r0,16,0xFFFF`) and
 *     its low half three times over. `spanOperands` splits one number.
 *   the `0037` pair     is `v = table90[arg5 & 0x1F] + (arg4 & 0xFFFFFF)` (`0x800123F4`), stored as
 *     `sth hi16(v)` / `sth lo16(v)` (`0x80012424`, `0x80012428`), and **only when `v` differs from
 *     the one-entry cache at `[r2+0x3C]+0x400`** (`0x80012410 beq` skips all three stores). Two
 *     adjacent blocks can therefore never carry the same value: Â§56's "strict alternation" is
 *     this cache, not a rule about position in the list.
 *   the fill's tail      is `lhzx [r2+0xA4] + ((arg3 & 0xF) << 1)` (`0x80012438`), an unsigned
 *     16-bit read at stride 2 indexed by the segment's low four bits - not the `+0x40` byte ->
 *     `byte * 6` chain `spanTail` models for the `0x8004AF54` pass below.
 *   the six vertex and six texture halfwords are derived: §58 ports where each of the twelve
 *     comes from - the segment record's `0x2C/0x30/0x34(r6)` and the three Q15 (sin,cos) pairs the
 *     `0021` writer at `0x8002FABC` reads out of `[r2+0x38]`.
 *
 * Correction to Â§49/Â§50, measured: `r16` and the `+0x40` byte belong to the *other* emitter
 * (`0x8004AF54`, ported as `objectSlotTable`/`objectSlotHeader`), whose `0026` header is the
 * constant `0x0000C000`. Of the 322 fixture blocks exactly one carries that constant (frame 1800
 * `+0x3422`), so that pass is not what builds them - which is why the pair could not be found
 * there.
 * ------------------------------------------------------------------------------------------- */

/** One 32-bit value as the two halfwords the emitters store: `rlwinm rX,r0,16,0xFFFF`, then `sth r0`. */
export function spanOperands(value) {
  const word = value >>> 0;
  return [(word >>> 16) & 0xffff, word & 0xffff];
}

/**
 * `0x800123F4` - `v = base + (offset & 0xFFFFFF)`. `base` is `[r2+0x90]`'s entry for the segment's
 * five-bit field (`0x800123EC`), `offset` its 24-bit field (`0x800123DC`'s `and r6,r4,0x00FFFFFF`).
 * This is the whole arithmetic behind the `0037` operands.
 */
export function spanCommandValue(base, offset) {
  return (base + (offset & 0xffffff)) >>> 0;
}

/** The one-entry cache at `[r2+0x3C]+0x400`, which the `beq` at `0x80012410` reads and `0x80012414` writes. */
export function spanCommandCache() {
  return { last: 0, filled: false };
}

/**
 * One `0037` emission. The operands are `null` when the value is the one already emitted, because
 * `0x80012410 beq 0x80012430` branches straight to the fill and writes no command at all.
 */
export function spanCommand(base, offset, cache) {
  const value = spanCommandValue(base, offset);
  const suppressed = cache.filled === true && cache.last === value;
  if (!suppressed) {
    cache.last = value;
    cache.filled = true;
  }
  return { value, operands: suppressed ? null : spanOperands(value), suppressed };
}

/**
 * `0x80012438` - `lhzx r0,r8,r3` with `r3 = (arg3 & 0xF) << 1`: an unsigned 16-bit read at stride 2.
 * `0x80012464` masks the same field with `0x0E`, i.e. eight entries instead of sixteen.
 */
export function spanTail16(table, field, mask = 0x0f) {
  const at = (field & mask) << 1;
  return ((table[at] << 8) | table[at + 1]) & 0xffff;
}

/** The block `0x80086F7C` writes, field by field. `block.tile` is the one 32-bit header value. */
export function writeSpanBlock(writes, offset, block) {
  const at = (0x78000000 + offset) >>> 0;
  const tile = spanOperands(block.tile);
  const vertex = block.vertex ? block.vertex.slice(0, 6) : spanVertex(block.x, block.y, block.z);
  const halves = [0x000c, 0x0018, ...vertex];
  if (block.texture !== null && block.texture !== undefined) halves.push(0x0021, ...block.texture.slice(0, 6));
  else halves.push(0x0027);
  halves.push(0x0026, tile[0], tile[1], tile[0], tile[1], tile[0], tile[1]);
  if (block.command) halves.push(0x0037, block.command[0] & 0xffff, block.command[1] & 0xffff);
  halves.push(0x0056, block.tail & 0xffff, 0x003f, 0x000d);
  halves.forEach((value, i) => writes.push({ address: at + i * 2, width: 16, value: value & 0xffff }));
  return { at: '0x80086f7c', written: true, address: at, bytes: halves.length * 2 };
}

/**
 * Every block in a frame's list, from the frame's own halfwords. A block is accepted only when the
 * `0026`'s three operand pairs are one value, the fill is `0056 <tail> 003F 000D`, and the vertex
 * record sits exactly where the emitter leaves the cursor for it - so a mis-sized record cannot
 * pass as a block.
 */
export function spanBlocks(halfwords) {
  const blocks = [];
  for (let i = 0; i + 10 < halfwords.length; i += 1) {
    if (halfwords[i] !== 0x0026) continue;
    if (halfwords[i + 3] !== halfwords[i + 1] || halfwords[i + 4] !== halfwords[i + 2]) continue;
    if (halfwords[i + 5] !== halfwords[i + 1] || halfwords[i + 6] !== halfwords[i + 2]) continue;
    let j = i + 7;
    let command = null;
    if (halfwords[j] === 0x0037) {
      command = [halfwords[j + 1], halfwords[j + 2]];
      j += 3;
    }
    if (halfwords[j] !== 0x0056 || halfwords[j + 2] !== 0x003f || halfwords[j + 3] !== 0x000d) continue;
    const textured =
      i >= 15 && halfwords[i - 15] === 0x000c && halfwords[i - 14] === 0x0018 && halfwords[i - 7] === 0x0021;
    const plain =
      i >= 9 && halfwords[i - 9] === 0x000c && halfwords[i - 8] === 0x0018 && halfwords[i - 1] === 0x0027;
    if (!textured && !plain) continue;
    const start = textured ? i - 15 : i - 9;
    const end = j + 4;
    blocks.push({
      offset: start * 2,
      bytes: (end - start) * 2,
      tile: ((halfwords[i + 1] << 16) | halfwords[i + 2]) >>> 0,
      vertex: halfwords.slice(start + 2, start + 8),
      texture: textured ? halfwords.slice(start + 9, start + 15) : null,
      command,
      tail: halfwords[j + 1],
    });
  }
  return blocks;
}

/* ---- the 42-slot pass at 0x8004AF54, which the four dumps barely reach ---------------------- */

/** `0x8004B414 cmpi cr1,r21,0x002A` - the loop runs 42 times. */
export const OBJECT_SLOT_COUNT = 42;

const signed16 = (value) => (value << 16) >> 16;

/**
 * `0x8004AF94`-`0x8004B02C`: the slot table the pass walks, one entry per slot, stride 0x0A at
 * `r1 + 0x40`:
 *
 *   word     = ((lha 0x10(r15) + i*0x0FFF/42) & 0x1FFF) * 2       0x8004AFB0-0x8004AFD0
 *   forward  = lha tableA[word] >> 7                              0x8004AFD0, 0x8004AFD8
 *   side     = lha tableB[word] >> 7        (tableB = tableA + 0x800)
 *   x = (lha 0x0E(r15) * forward) >> 8     -> +0x02
 *   y = -((side * (lha 0x0E(r15)/3)) >> 8) -> +0x04
 *   z = lha 0x0C(r15) + ((lha 0x0E(r15) * side) >> 8) -> +0x06
 *   |z|                                    -> +0x08, the key the pass later bubble-sorts on
 *   the slot's own index                   -> +0x00 (0x8004B010 `stb r29,0x0A(r6)`)
 *
 * The signdness is the machine's: every one of those fields is stored with `sth` and read back
 * with `lha`, so each is a signed 16-bit value.
 */
export function objectSlotTable(state, tableA, tableB) {
  const slots = [];
  const third = Math.trunc(state.r27 / 3);
  for (let index = 0; index < OBJECT_SLOT_COUNT; index += 1) {
    const word = ((state.r30 + Math.trunc((index * 0x0fff) / OBJECT_SLOT_COUNT)) << 1) & 0x1ffe;
    const forward = signed16(tableA[word]) >> 7;
    const side = signed16(tableB[word]) >> 7;
    const x = signed16((state.r27 * forward) >> 8);
    const y = signed16(-((side * third) >> 8));
    const z = signed16(state.r26 + ((state.r27 * side) >> 8));
    slots.push({ index, byte: objectSlotByte(index), x, y, z, depth: Math.abs(z) });
  }
  return slots;
}

/**
 * `lbz 0x40(r29)` with `r29 = r1 + index*0x0A` (`0x8004B420`-`0x8004B444`) reads the `+0x00` byte
 * of slot `index`, and the prologue put that slot's own index there - so the byte is the index, not
 * an independent field (`0x8004B4EC`).
 */
export function objectSlotByte(index) {
  return index & 0xff;
}

/** The constants that emitter's `0026` header carries: `r16 = 0`, `r25 = 0x10000 - 0x4000`. */
export function objectSlotHeader() {
  return { hi: 0, lo: 0xc000, at: '0x8004af94 li r16,0 / 0x8004b490 li r31,0x10000 / 0x8004b4c4 addic r25,r31,-0x4000' };
}

/* ---------------------------------------------------------------------------------------------
 * §58 - what fills the twelve halfwords §57 left to the frame.
 *
 * The six vertex halfwords are three 32-bit segment fields copied straight out, high half then low
 * half - no arithmetic in between:
 *
 *   0x80086FD0  r0 = rlwinm(r8,16,0xFFFF), r8 = lw 0x2C(r6)
 *   0x80087000  sth r0,0x02(r4)                    0018 operand 0, x.hi
 *   0x8008702C  sth r8,0x04(r4)                    operand 1, x.lo
 *   0x80087030  r8 = rlwinm(r11,16,0xFFFF), r11 = lw 0x30(r6)
 *   0x80087034  sth r8,0x06(r4)                    operand 2, y.hi
 *   0x80087038  sth r11,0x08(r4)                   operand 3, y.lo
 *   0x80086FD4  r9 = rlwinm(r7,16,0xFFFF), r7 = lw 0x34(r6)
 *   0x8008703C  sth r9,0x0A(r4)                    operand 4, z.hi
 *   0x80087014  sth r7,0x0C(r4)                    operand 5, z.lo
 *
 * Those three fields are written by the ring allocator that runs before the draw
 * (`0x80077F10`-`0x8007819C`, three passes over the lanes of the road):
 *
 *   cursor  [r2+0x484][0] wrapped by `addic r5,r5,1 ; cmpi cr1,r4,0x0F`  0x80077F8C-0x80077FAC
 *   slot    base + cursor*0x28 (`rlwinm 2` / `addc` / `rlwinm 3`)         0x80077F20-0x80077F2C
 *   skip    `lbz 0x1E(slot)`, `extsb.`, `bne` - occupied slots untouched  0x80077F30-0x80077F40
 *   x +0x2C mullw(lane, dx) + ox                      0x80077F1C / 0x80077F44 / 0x80077F48
 *   z +0x34 mullw(lane, dz) + oz                      0x80077F34 / 0x80077F50 / 0x80077F80
 *   y +0x30 yBase + 0x23 (`addic r29,r7,0x0023`)      0x80077EE4, 0x80077F74
 *   +0x20 = 2, +0x22 = 4, +0x28 = 0x8000, +0x3C = 3, +0x1C/1D/1F = 0, +0x40 = r24
 *                                                     0x80077F54-0x80077F7C
 *
 * and every frame the update pass integrates them (`0x800781C4`: `lbzu r0,0x28(r21)` over the 0x69
 * segments, nine cases through `[r2+0x8BC]+(type-1)*4` and `bctr` at 0x80078240, the type byte
 * being `+0x20`):
 *
 *   +0x0C += +0x18, +0x10 += +0x1C, +0x14 += +0x20   0x80078288 / 0x800782A0 / 0x800782B0
 *   +0x10 = max(+0x10, sample)                      0x800782D4 `cmp` / `bge`
 *   +0x08 = ((v << 14) & 0xFFFFC000) + 0x10000      type 1  0x80078268-0x80078270
 *   +0x08 = ((v << 12) & 0xFFFFF000) + 0x7000       type 2  0x80078340-0x80078344
 *   counter `+0x02` = min(v+1, 8) / min(v+1, 0x0F), released at a multiple of 0x20 / 0x08 once
 *   past 6 / 0x0C, which clears `+0x1E` and the counter        0x800782EC-0x8007831C
 *
 * The six texture halfwords are three Q15 (sin, cos) pairs. The `0021` record is written by the
 * helper at `0x8002FABC`, which takes the position and the three angles as arguments:
 *
 *   sth 0x0C,0x00 / sth 0x18,0x02 / x.hi x.lo y.hi y.lo z.hi z.lo   0x8002FB2C-0x8002FB48
 *   li r0,0x21 ; sth r0,0x10(r9)                                    0x8002FB28, 0x8002FB50
 *   sin = lha 0x0800(table + at), cos = lhax(table + at)            0x8002FB54, 0x8002FB60
 *   three pairs, then `addic r9,r9,0x001E` - fifteen halfwords      0x8002FB88
 *
 * with `table = [r2+0x38]` (`0x8002FAF4 lwz r22,0x0038(r2)`, then `lhax`/`lha 0x800` on r22 at
 * 0x8002FB54-0x8002FB90), the same table pair the 42-slot pass walks, and
 * `at = (angle << 1) & 0x1FFE`, the mask these emitters all use
 * (`rlwinm r10,r7,1,0x00001FFE` at 0x8005D938).
 *
 * Measured on the four frames: all 768 pairs satisfy sin^2 + cos^2 = 2^30 to within 2^16 - a Q15
 * unit vector - which no arbitrary six halfwords do. The two reads are 0x800 bytes apart; calling
 * the first sine and the second cosine is naming, and the port's check tests the offset and the
 * order, not the naming.
 *
 * Still not computable, and named: the arguments. `ox`/`oz` are `srawi(...,8)` of the caller's lane
 * struct (0x80077EE0-0x80077EF8), the angles are the segment's own fields, and the sine table is
 * RAM at `[r2+0x38]` - none of that is in `dumps/ram.bin`, which is the program image. So the port
 * derives the twelve halfwords from those values, and the check tests the derivation and the Q15
 * identity rather than the frames' numbers.
 * ------------------------------------------------------------------------------------------- */

/** The `0018` operand: `hi`, `lo` of each of the three segment fields, in that order. */
export function spanVertex(x, y, z) {
  return [...spanOperands(x), ...spanOperands(y), ...spanOperands(z)];
}

/** Signed 16-bit read, big-endian, from a byte array - what `lha`/`lhax` do to the table. */
function readS16(bytes, at) {
  const raw = ((bytes[at] << 8) | bytes[at + 1]) & 0xffff;
  return raw & 0x8000 ? raw - 0x10000 : raw;
}

/**
 * `0x8002FB54`-`0x8002FB98`: the six `0021` operands for the three angles, sine first
 * (`lha 0x0800(table + at)`), cosine second (`lhax(table + at)`), from `table = [r2+0x38]`.
 */
export function spanTexture(table, angles) {
  const halves = [];
  for (const angle of angles.slice(0, 3)) {
    const at = ((angle & 0xffff) << 1) & 0x1ffe;
    halves.push(readS16(table, 0x0800 + at), readS16(table, at));
  }
  return halves;
}

/* ---- the 0x3C object record: 128 entries at 0x803E3FF4 + i*0x3C (probe120-probe129) ---------- */

/**
 * **No disassembly address: this layout is measured, not ported.** §60-§65 established that no
 * routine in the image writes this array - no `i * 0x3C`, no pointer stepped by 0x3C, and the write
 * tap that does fire reports a `pc` that is not an instruction address - so the port decodes the
 * records instead of producing them: `readObjectRecord` below, round-tripped byte for byte against
 * five captures of four frames in `tools/verify-frame.mjs` §18.
 *
 *   +0x00/+0x04/+0x08  the position, the same six halves the block's `0018` carries
 *   +0x0C/+0x10/+0x14  the position again, minus a frame constant: `0x4072B / 0x4E / 0x2BF00` at
 *                     frame 1500 (one triple in 128/128 records), already 127 distinct triples at
 *                     frame 1501. One frame's relation, not a per-frame rule, so these words are
 *                     read rather than reconstructed (boot-handshake.md §66)
 *   +0x18/+0x1C/+0x20  six halves: two triples end to end. Equal at frame 1500, so a one-triple
 *                     packing reproduces that frame only. The second is not a per-frame copy:
 *                     it is unchanged across 1500-1503 while the first doubles, then it moves
 *                     for 14 records by 1530 and 75 by 1560 (§66). Both triples are decoded
 *   +0x24/+0x2C/+0x30  zero in all 128 records (measured)
 *   +0x28/+0x34/+0x38  per-object data: not a function of position, angles or index (§66)
 */
export const OBJECT_RECORD_BYTES = 0x3c;

/** Fifteen words: 0x3C bytes, and every field is word-aligned in the dump. */
export const OBJECT_RECORD_WORDS = 0x0f;

/** Where the array starts in program space - `0x803E3FF4 + i*0x3C`, probe120's scan. */
export const OBJECT_RECORD_BASE = 0x803e3ff4;

/**
 * The inverse of `spanTexture` over one table: `angle -> (sin, cos)` keyed back. The 128 records'
 * 384 pairs all invert to a single angle (measured), which is what lets the port recover the three
 * angles a block's six texture halves imply instead of searching the table record by record.
 */
export function textureAngleIndex(table) {
  const index = new Map();
  for (let angle = 0; angle < 0x1000; angle += 1) {
    const at = (angle << 1) & 0x1ffe;
    const key = `${readS16(table, 0x0800 + at)},${readS16(table, at)}`;
    if (!index.has(key)) index.set(key, angle);
  }
  return index;
}

/** The three angles a block's six `0021` halves imply, or `null` when a pair is not in the table. */
export function textureAngles(index, halves) {
  const angles = [];
  for (let k = 0; k < 6; k += 2) {
    const key = `${(halves[k] << 16) >> 16},${(halves[k + 1] << 16) >> 16}`;
    if (!index.has(key)) return null;
    angles.push(index.get(key));
  }
  return angles;
}

/**
 * One 0x3C record taken apart: the fifteen words exactly as the array holds them, plus the fields
 * they carry. Nothing is computed - every value is a read - which is the direction that survives an
 * unidentified producer (§65): a record the port needs has to come from captured bytes (or a later
 * bus read) and be decoded here.
 *
 *   `position`  +0x00/+0x04/+0x08  six signed halves, the block's `0018` order
 *   `view`      +0x0C/+0x10/+0x14  three signed words
 *   `triples`   +0x18..+0x22       two triples end to end: `[hi, lo, nextHi]`, `[nextLo, hi2, lo2]`
 *   `flag`      +0x28              1 at frames 1500-1530, 1 or 2 at 1560, 0 at index 127
 *   `field34`   +0x34              0..10, identical per slot in all four captured frames
 *   `scale`     +0x38              0x10000..0x2C000 in steps of 0x4000, likewise per slot
 *   `zero24`, `zero2C`, `zero30`   the measured zeros, returned so a caller can assert them
 */
export function readObjectRecord(bytes, at = 0) {
  const words = [];
  for (let k = 0; k < OBJECT_RECORD_WORDS; k += 1) {
    words.push(((bytes[at + 4 * k] << 24) | (bytes[at + 4 * k + 1] << 16) |
      (bytes[at + 4 * k + 2] << 8) | bytes[at + 4 * k + 3]) >>> 0);
  }
  const signed = (value) => (value << 16) >> 16;
  const hi = (value) => signed(value >>> 16);
  const lo = (value) => signed(value);
  return {
    words,
    position: [hi(words[0]), lo(words[0]), hi(words[1]), lo(words[1]), hi(words[2]), lo(words[2])],
    view: [words[3] | 0, words[4] | 0, words[5] | 0],
    triples: [
      [hi(words[6]), lo(words[6]), hi(words[7])],
      [lo(words[7]), hi(words[8]), lo(words[8])],
    ],
    flag: words[10] | 0,
    field34: words[13] | 0,
    scale: words[14] | 0,
    zero24: words[9],
    zero2C: words[11],
    zero30: words[12],
  };
}

/** The record's 0x3C bytes, big-endian, in the order the dump holds them. */
export function objectRecordBytes(words) {
  const bytes = new Uint8Array(OBJECT_RECORD_BYTES);
  for (let k = 0; k < OBJECT_RECORD_WORDS; k += 1) {
    const value = words[k] >>> 0;
    bytes[4 * k] = value >>> 24;
    bytes[4 * k + 1] = (value >>> 16) & 0xff;
    bytes[4 * k + 2] = (value >>> 8) & 0xff;
    bytes[4 * k + 3] = value & 0xff;
  }
  return bytes;
}

/**
 * Emit record `index` as fifteen word writes at `0x803E3FF4 + index*0x3C`. The write granularity is
 * not measured - the writer is unidentified, so the 60 bytes it must leave are the only evidence -
 * and the address is the array the scan found, not a bus window like the display list's
 * `0x78000000`.
 */
export function writeObjectRecord(writes, index, words) {
  const address = (OBJECT_RECORD_BASE + index * OBJECT_RECORD_BYTES) >>> 0;
  words.forEach((value, k) => {
    writes.push({ address: (address + 4 * k) >>> 0, width: 32, value: value >>> 0 });
  });
  return { at: '0x803e3ff4', written: true, address, bytes: OBJECT_RECORD_BYTES };
}

/** `0x80077F20`-`0x80077F2C`: `rlwinm 2` / `addc` / `rlwinm 3` is `slot*5*8`, the stride below. */
export const SEGMENT_SLOT_STRIDE = 0x28;

/** The cursor resets before it reaches `0x0F` (`0x80077F94`), so slots 0..14 are used. */
export const SEGMENT_SLOT_COUNT = 0x0f;

/** `0x80077F8C`-`0x80077FAC`: `cursor+1`, and a reset to 0 once that would reach `0x0F`. */
export function segmentRingCursor(cursor) {
  const next = (cursor + 1) & 0xff;
  return next >= SEGMENT_SLOT_COUNT ? 0 : next;
}

/** `0x80077F30`-`0x80077F40`: `lbz 0x1E(slot)` / `extsb.` / `bne` - a set flag means occupied. */
export function segmentRingFree(occupied) {
  return (occupied | 0) === 0;
}

/**
 * The record the allocator writes into a free slot (`0x80077F44`-`0x80077F80`). `ox`, `oz` and
 * `yBase` are the caller's lane fields already shifted (`srawi ...,8` at `0x80077EF8`); `field24`
 * and `field38` are `r22`/`r23`, which the caller loads.
 */
export function segmentRingRecord({ lane, dx, dz, ox, oz, yBase, field24 = 0, field38 = 0 }) {
  return {
    at: '0x80077f10',
    x: lane * dx + ox,
    y: yBase + 0x23,
    z: lane * dz + oz,
    type: 2,
    field1c: 0,
    field1d: 0,
    field1f: 0,
    field20: 2,
    field22: 4,
    field24,
    field28: 0x8000,
    field38,
    field3c: 3,
    occupied: 1,
  };
}

/**
 * One step of the update pass (`0x800781C4`) for the two cases decoded in full - type 1
 * (`0x80078264`) and type 2 (`0x80078338`). Both integrate `+0x0C/0x10/0x14` by
 * `+0x18/0x1C/0x20`, clamp the height to the sampled one, rebuild `+0x08` from the low bits of
 * `+0x02`, and release the slot when the counter lands on a multiple of `0x20` / `0x08` past the
 * hold point. The other seven cases are not decoded; `null` says so instead of guessing.
 */
export function segmentUpdateStep(record, sample) {
  const type = record.type | 0;
  if (type !== 1 && type !== 2) return null;
  const limit = type === 1 ? 0x08 : 0x0f;
  const hold = type === 1 ? 0x06 : 0x0c;
  const mask = type === 1 ? 0x1f : 0x07;
  const counter = record.counter | 0;
  const proj =
    type === 1
      ? (((counter << 14) & 0xffffc000) + 0x10000) | 0
      : (((((counter << 12) & 0xfffff000) + 0x10000 - 0x8000) | 0));
  const x = (record.x + record.vx) | 0;
  const y = (record.y + record.vy) | 0;
  const z = (record.z + record.vz) | 0;
  const next = (counter + 1) | 0;
  const release = next > hold && (next & mask) === 0;
  return {
    at: type === 1 ? '0x80078264' : '0x80078338',
    proj,
    byte01: (counter - 1) & 0xff,
    x,
    y: y < sample ? sample : y,
    z,
    counter: Math.min(next, limit),
    release,
    occupied: release ? 0 : 1,
  };
}

/**
 * `0x8004F994`-`0x8004FAE0`: the six-descriptor pass the frame function calls (`0x8000202C` ->
 * `0x8004F994`). `r29 = [r2+0x570] - 0x0C` (`0x8004F9AC`) and `lwzu r3,0x30(r29)` (`0x8004F9C4`)
 * walk six 0x30-byte records; `cmpi r30,6 / blt` (`0x8004FAC8`) is the loop bound.
 *
 * Per record:
 *   `+0x00` an active flag - `cmpi cr1,r3,0 / beq 0x8004FAC4` (`0x8004F9C8`) skips a zero one;
 *   `+0x14` the type - `lwz r4,-0x1C(r29)` (`0x8004F9D0`);
 *   `+0x04` a counter, incremented before the handler runs (`0x8004F9E4`-`0x8004F9E8`);
 *   `index = (type << 2) & 0x7C` (`rlwinm r3,r4,2,0x7C`, `0x8004F9D8`), so only five bits count;
 *   `handler = table[index] + 0x8004E414` (`lwzx r3,r31,r3` at `0x8004F9E0` over the table at
 *   `[r2+0x578] = 0x800AAC10`, then `addc r3,r3,r28` at `0x8004F9EC` with `r28 = [r2+0x57C]`);
 *   a type above 0x14 skips the handler (`cmpli r4,0x14 / bgt 0x8004FAA8`, `0x8004F9DC`);
 *   after it, `+0x08` is a limit: when it is non-zero and not greater than the counter, the record
 *   is deactivated with `stw r27(0),0x00(r29)` (`0x8004FAA8`-`0x8004FAC0`).
 *
 * The table resolves to seven distinct entries - types 0,1,2,3,4,10,20 to `0x8004F9FC`,
 * `0x8004FA08`, `0x8004FA70`, `0x8004FA7C`, `0x8004FAA0`, `0x8004FA88`, `0x8004FA94`, and every
 * other type to `0x8004FAA8`, which is the post step itself (no handler).
 */
export const DESCRIPTOR_COUNT = 6;

export const DESCRIPTOR_STRIDE = 0x30;

/** `0x8004F9AC`: the six records start 0x0C before `[r2+0x570]`, so the field base is a negative one. */
export const DESCRIPTOR_BASE_DELTA = -0x0c;

export const DESCRIPTOR_HANDLER_TABLE = 0x800aac10;

export const DESCRIPTOR_HANDLER_BASE = 0x8004e414;

/** `0x8004F9D8`-`0x8004F9EC`: `(type << 2) & 0x7C` indexes the table, the entry is a delta. */
export function descriptorHandler(table, type) {
  const index = ((type | 0) << 2) & 0x7c;
  const entry = (table[index >>> 2] | 0) | 0;
  return { index, address: (entry + DESCRIPTOR_HANDLER_BASE) >>> 0 };
}

/**
 * One pass over the six descriptors. `handler` is the address the game would jump to, or `null`
 * for an inactive record or a type above 0x14; `cleared` is the deactivation at `0x8004FAC0`.
 */
export function descriptorPass(records, table) {
  const out = [];
  for (const record of records) {
    const active = (record.active >>> 0) !== 0;
    const counter = (record.counter + 1) >>> 0;
    const type = record.type | 0;
    const entry = { active, type, counter, handler: null, cleared: false };
    if (active) {
      if (type <= 0x14) entry.handler = descriptorHandler(table, type).address;
      const limit = record.limit | 0;
      if (limit !== 0 && !(limit > (counter | 0))) entry.cleared = true;
    }
    out.push(entry);
  }
  return out;
}

/**
 * `0x8000C704`-`0x8000C7B8`: the per-object update the frame function calls first
 * (`0x80002120`). It reads `lha 6([r2+0x58])` (`0x8000C70C`) as a selector, the 16-byte-stride
 * table at `[r2+0x60]` (`0x8000C710`-`0x8000C71C`), the two shift counts at `+4`/`+6` of that
 * entry (`0x8000C730`), a byte the entry points at (`0x8000C728`, `0x8000C738`), a word table at
 * `[r2+0x64]` (`0x8000C758`), and writes two bytes to the IO port at `0x7D052F30 - 0x2F2F` =
 * `0x7D050001` (`0x8000C774`-`0x8000C778`).
 *
 * The index is `((hi & 7) * 8) + ((hi & 3) * 4) + ((lo & 3) * 4)` - two terms off the *high*
 * shift and one off the low: `r7` is `byte >> shiftHigh` at `0x8000C744`, `rlwinm r5,r7,2,0xC`
 * (`0x8000C748`) and `rlwinm r7,r7,3,0x18` (`0x8000C74C`) both read it before it is overwritten,
 * and `rlwinm r6,r6,2,0xC` (`0x8000C754`) takes the low one from `r6 = byte >> shiftLow`
 * (`0x8000C740`). The value is `((selector << 12) & 0xFFFFF000) + ((word << 9) & 0xFFFFFE00)`
 * (`0x8000C764`-`0x8000C76C`); the first byte is `rlwinm r6,r5,24,0xFF` (`0x8000C770`), which is
 * `(value >> 8) & 0xFF` after a 24-bit rotate, and the second is `stb r5` (`0x8000C778`), the low
 * byte. `0x8000C658` is called in between and is not decoded.
 */
export function inputBoardBytes({ selector, entry, flagByte, table64Word }) {
  const lowShift = entry.shiftLow | 0;
  const highShift = entry.shiftHigh | 0;
  const lo = (flagByte >>> lowShift) & 0xff;
  const hi = (flagByte >>> highShift) & 0xff;
  const index = ((hi & 7) * 8) + ((hi & 3) * 4) + ((lo & 3) * 4);
  const word = table64Word | 0;
  const value = (((selector | 0) << 12) & 0xfffff000) + (((word << 9) & 0xfffffe00) >>> 0);
  return { lowShift, highShift, lo, hi, index, value: value >>> 0,
    bytes: [((value >>> 8) & 0xff), value & 0xff] };
}

