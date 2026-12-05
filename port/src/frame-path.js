/**
 * The EXT0 frame path: `0x80000500` (the external-interrupt dispatcher) and `0x8000202C` (the
 * per-vblank display-list builder), with the helpers it calls.
 *
 * Why this is the frame path: `0x8000202C` is the EXT0 arm of the dispatcher, EXISR bit 4
 * (`0x10`) is the Voodoo's vblank pin (`vblank_callback().set_inputline(m_maincpu,
 * INPUT_LINE_IRQ0)`), and it is the only place the host writes the display list the CG board
 * consumes. `boot-handshake.md` §19 establishes the rest: the PowerPC cannot reach the Voodoo, so
 * everything it contributes to a picture passes through the CG shared RAM that this routine
 * writes.
 *
 * The dispatcher, whole:
 *
 *   80000500  stwu r1,-0x1000 / stw r0,0x80 / stmw r2,0x88     ; save r0,r2-r31
 *   8000050c  mfspr r26,lr / r27,ctr / mfcr r28 / r29,xer / r30,srr0 / r31,srr1
 *   80000528  mfdcr r31,exisr
 *   8000052c  andi. r30,r31,0x0010        ; EXT0  -> vblank
 *   80000534  andi. r30,r31,0x04000000    ; SPUT  -> 0x800A7E54
 *   8000053c  andi. r30,r31,0x00100000    ; DMA3  -> 0x800A7F44
 *   80000544  b 0x80000594                ; nothing recognised: `b 0x80000594`, a self-branch
 *   80000548  bl 0x8000202C / b 0x80000560
 *   80000560  wrteei                    ; re-enable interrupts
 *   80000564.. lmw / mtspr lr,ctr / mtcrf 0xFF / mtspr xer,srr0,srr1 / lmw r2 / addi r1
 *   8000058c  rfi
 *
 * The order of the three tests is the order of the `andi.` chain, so a frame where several bits are
 * pending always takes EXT0 first. §16 measured the pending set after boot: EXIER holds `0x10` from
 * frame 590 onwards and nothing else, so on this cabinet the vblank arm is the only one that runs.
 *
 * `0x8000202C`, whole (r31 = [r2+4] = the global block, 0x80250004):
 *
 *   80002030  lwz r3,0x0000(r2) / lwz r3,0(r3)    ; [[r2+0]] - the boot's word at 0x80250000,
 *   80002040  cmpi r3,0                            ; set to 1 by 0x800022AC
 *   80002054  bne 0x80002064
 *   80002058  b 0x80006720                         ; flag clear: CG handover only, no counter
 *   80002064  stw r3,0x30(r31)                     ; global+0x30 = counter + 1
 *   80002070  mtcrf 1,r3 / bso cr7,0x800020E8      ; CR7[SO] = bit 31, so odd counters skip
 *   80002078  lhz r3,0x0002(r31) / bne 0x800020E8  ; global+2 must be 0
 *   80002084  bl 0x800090A8                        ; bank handshake decision
 *   80002090  bl 0x80009050                        ; decided: append 0, flip the bank
 *   80002098  bl 0x80008F78                        ; not decided: reset the cursor only
 *   800020A0.. sth 2 at the cursor, cursor += 2    ; this frame's marker
 *   800020B8  bl 0x800090FC                        ; commit -> global+0x34A via 0x8000A948
 *   800020BC  lbz r3,0x34A(r31) / beq 0x800020E8
 *   800020C8  bl 0x8000F908                        ; the list header
 *   800020CC  bl 0x8000EFCC / beq 0x800020E8
 *   800020E4  bl 0x80008F9C                        ; the 16-byte record
 *   800020E8  bl 0x8004E068                        ; every frame
 *   800020EC  lhz r3,0x0002(r31) / bne 0x80002160  ; global+2 gate, second half
 *   800020FC  sth 1,0x02(r31)                      ; set the gate
 *   80002110  mtcrf 1,r4 / bso cr7,0x80002158      ; again: odd counters skip the block
 *   8000211C  stw r4,0x34(r31)                     ; global+0x34 = global+0x34 + 1
 *   80002120..80002138  eight calls                ; 0x8000C704 .. 0x800089148
 *   8000213C..80002154  three stores at 0x7D010006 ; 0, 0, 0x80 - the watchdog
 *   80002158  sth 0,0x02(r31)                      ; clear the gate on both paths
 *
 * **Measured.** `probe96` sampled all of it every frame from 500 to 800, `probe97` the comm
 * register and the descriptor's handshake bytes, `probe98` the list's first 32 bytes:
 *
 * | frame | counter | cursor | 0x78000000.. |
 * |---|---|---|---|
 * | 590 | `FFFFFFFF` | `78000000` | game-code bytes, no header |
 * | 591 | `00000000` | `78000020` | `00020003 010000C0 010000C0 FE45FE45 00010000 0000FFFF 0003467B 0003467B` |
 * | 592-594 | `1`..`3` | `78000020` | unchanged |
 * | 595 | `4` | `7800002C` | the game code moved the cursor between frames |
 *
 * so a frame with an even counter builds the 0x20-byte head below, a frame with an odd counter
 * touches nothing, and `global+0x34A` (the commit flag) is `1` from frame 588 onwards. The counter
 * series and the second gate's parity were checked against `probe96` frames 594-619: `global+0x34`
 * goes `1,2,2,3,3,...,E` as the counter goes `3,4,5,...,1C`, i.e. it increments on the even values
 * and only those.
 *
 * What a frame does *not* contain is the drawing: between this routine and the 0x2E00 bytes §19.2
 * attributes to a frame, the game code writes the vertices. The head below is the whole of what
 * `0x8000202C` itself puts in shared RAM.
 */

import { handoverToCg } from './boot.js';
import { CG_COMM, CG_SHARED } from './cgboard.js';
import { advanceClock, createVblankClock } from './vblank.js';

/** `andi. 0x10` at 0x8000052C: `PPC4XX_IRQ_BIT_EXT0`, the vblank pin. */
export const EXT0_BIT = 0x10;

/** `andi. 0x4000000` at 0x80000534: `PPC4XX_IRQ_BIT_SPUT`, the JVS serial transmitter. */
export const SPUT_BIT = 0x04000000;

/** `andi. 0x100000` at 0x8000053C: `PPC4XX_IRQ_BIT_DMA3`. */
export const DMA3_BIT = 0x00100000;

/** Global-block offsets the frame code uses, from the disassembly above. */
export const FRAME = Object.freeze({
  counter: 0x30,
  gate: 0x02,
  prologueCounter: 0x34,
  depth: 0x3c,
  commitFlag: 0x34a,
  listFlag: 0x304,
});

/** The descriptor at `[[r2+8]]` = 0x8025030C: the list cursor and the two handshake bytes. */
export const DESCRIPTOR = Object.freeze({
  address: 0x8025030c,
  statusWord: 0x10,
  cursor: 0x18,
  handshakeByte: 0x24,
  handshakeHalf: 0x26,
});

/** The window the list lives in (`hornet_map`: `0x78000000-0x7800ffff`). */
export const LIST_BASE = CG_SHARED.base;

/** `CG_COMM` low halfword: `sth` at 0x780C0000 writes lanes 16-31. */
export const COMM_WORD = CG_COMM.base;

/** `0x8000213C..0x80002154`: the watchdog at `0x7D010006` (`hornet.cpp` sysreg case 6). */
export const WATCHDOG = 0x7d010006;

/**
 * The list header `0x8000F908` writes at the cursor, in the order of the instructions:
 * `sth r6(3),0` / `sth 0x100,2` / `sth 0xC0,4` / `sth 0x100,6` / `sth 0xC0,8` /
 * `sth 0xFE45,A` / `sth 0xFE45,C`, then `stw cursor+0x0E`.
 */
export const LIST_HEADER = Object.freeze({
  at: '0x8000f908',
  halfwords: Object.freeze([
    Object.freeze([0x00, 0x0003]),
    Object.freeze([0x02, 0x0100]),
    Object.freeze([0x04, 0x00c0]),
    Object.freeze([0x06, 0x0100]),
    Object.freeze([0x08, 0x00c0]),
    Object.freeze([0x0a, 0xfe45]),
    Object.freeze([0x0c, 0xfe45]),
  ]),
  bytes: 0x0e,
});

/** The marker `0x800020A8..0x800020B4` appends before the header. */
export const LIST_MARKER = Object.freeze({ at: '0x800020a8', value: 0x0002, bytes: 2 });

/** What `0x80008F9C` appends after the header: sixteen bytes, ending on the descriptor's word. */
export const LIST_RECORD = Object.freeze({ at: '0x80008f9c', bytes: 0x10, firstHalf: 0x0001, lastHalf: 0xffff });

/** The seven calls `0x8000202C` makes on even counters, after `0x80001560`, in order. */
export const PROLOGUE_CALLS = Object.freeze([
  0x8000c704, 0x80027f7c, 0x8004f994, 0x8000cfe4, 0x800505fc, 0x80042fb4, 0x80089148,
]);

/**
 * The descriptor: 0x30 bytes of the machine's RAM at 0x8025030C. The port stores it here because
 * the global block (`0x80250004`) does not cover it.
 */
export class ListDescriptor {
  bytes = new Uint8Array(0x30);

  read8(offset) {
    return this.bytes[offset & 0x1f];
  }

  write8(offset, value) {
    this.bytes[offset & 0x1f] = value & 0xff;
  }

  read16(offset) {
    const at = offset & 0x1e;
    return ((this.bytes[at] << 8) | this.bytes[at + 1]) & 0xffff;
  }

  write16(offset, value) {
    const at = offset & 0x1e;
    this.bytes[at] = (value >>> 8) & 0xff;
    this.bytes[at + 1] = value & 0xff;
  }

  read32(offset) {
    const at = offset & 0x1c;
    return (
      ((this.bytes[at] << 24) | (this.bytes[at + 1] << 16) | (this.bytes[at + 2] << 8) | this.bytes[at + 3]) >>> 0
    );
  }

  write32(offset, value) {
    const at = offset & 0x1c;
    const v = value >>> 0;
    this.bytes[at] = (v >>> 24) & 0xff;
    this.bytes[at + 1] = (v >>> 16) & 0xff;
    this.bytes[at + 2] = (v >>> 8) & 0xff;
    this.bytes[at + 3] = v & 0xff;
  }

  /** The cursor the list builder follows (`[[r2+8]]+0x18`). */
  get cursor() {
    return this.read32(DESCRIPTOR.cursor);
  }

  set cursor(address) {
    this.write32(DESCRIPTOR.cursor, address >>> 0);
  }
}

/**
 * `0x80000500` — deliver one external interrupt.
 *
 * `exisr` is the value the machine had in DCR 0x40. The two non-vblank arms are named rather than
 * modelled: §15 establishes that `0x800A7E54` is the JVS serial transmitter and `0x800A7F44` the
 * DMA channel, neither of which the frame path needs, and §16 that neither fires on this cabinet.
 */
export function dispatchExternal(bus, state, exisr) {
  const value = exisr >>> 0;
  if ((value & EXT0_BIT) !== 0) {
    return { at: '0x80000500', arm: 'ext0', bit: EXT0_BIT, handler: '0x8000202c', frame: vblankFrame(bus, state) };
  }
  if ((value & SPUT_BIT) !== 0) {
    return {
      at: '0x80000500',
      arm: 'sput',
      bit: SPUT_BIT,
      handler: '0x800a7e54',
      unported: ['0x800A7E54: the JVS serial-transmit handler (§15) - not part of the frame path and not ported'],
    };
  }
  if ((value & DMA3_BIT) !== 0) {
    return {
      at: '0x80000500',
      arm: 'dma3',
      bit: DMA3_BIT,
      handler: '0x800a7f44',
      unported: ['0x800A7F44: the DMA3 handler (§15) - not part of the frame path and not ported'],
    };
  }
  // 0x80000544 `b 0x80000594`, and 0x80000594 is `b 0x80000594`: the machine wedges.
  return { at: '0x80000500', arm: 'wedge', handler: '0x80000594', unported: ['an unrecognised EXISR bit wedges the machine in a self-branch at 0x80000594'] };
}

/** Write to a sysreg/window address, reporting whether the port's map accepted it. */
function writeMapped(bus, address, value, width = 8) {
  try {
    if (width === 8) bus.write8(address, value);
    else if (width === 16) bus.write16(address, value);
    else bus.write32(address, value);
    return { address, width, value: value >>> 0, mapped: true };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { address, width, value: value >>> 0, mapped: false };
  }
}

/** The shared-RAM offset a cursor address names, or null when it is outside the window. */
function listOffset(cursor) {
  const offset = (cursor >>> 0) - LIST_BASE;
  return offset >= 0 && offset < CG_SHARED.size ? offset : null;
}

/** Append one halfword at the descriptor's cursor and advance it (the pattern all three writers use). */
function appendHalf(bus, descriptor, value, writes) {
  const from = descriptor.cursor;
  const offset = listOffset(from);
  if (offset === null) return { address: from, value, written: false };
  bus.write16(LIST_BASE + offset, value);
  writes.push({ address: LIST_BASE + offset, width: 16, value });
  descriptor.cursor = (from + 2) >>> 0;
  return { address: LIST_BASE + offset, value, written: true };
}

/**
 * `0x800090A8` — `b 0x800065B0`, which is the whole routine:
 *
 *   800065c0  lbz r3,-0x7EBD(r3)     ; 0x780C0003, the CG comm byte the DSP writes
 *   800065c4  lbz r4,0x0024(r4)      ; the descriptor's handshake byte
 *   800065c8  xor r3,r3,r4
 *   800065cc  and r3,r3,0xC0
 *
 * Non-zero means the board's acknowledgement does not match the descriptor, so the frame resets
 * the cursor instead of starting a new bank.
 */
export function bankDecision(bus, descriptor) {
  const boardByte = bus.read8(COMM_WORD + 3) & 0xff;
  const shadow = descriptor.read8(DESCRIPTOR.handshakeByte);
  return { at: '0x800090a8', boardByte, shadow, result: (boardByte ^ shadow) & 0xc0 };
}

/**
 * `0x80009050` — close the list, flip the bank and tell the DSP:
 *
 *   80009068  addic r5,r6,2 / stw / sth r0(0),0(r6)   ; append a zero halfword
 *   80009070  li r4,0x78000000 / stw r4,0x18(r3)      ; cursor = the window base
 *   80009080  bl 0x80006500                           ; the flip
 *
 * and `0x80006500`:
 *
 *   80006514  xori r0,r0,0x80 / stb r0,0x24(desc)     ; handshake byte bit 7
 *   80006524  xori r4,r4,0x100 / sth r4,0x26(desc)    ; handshake halfword bit 8 = comm bit 24
 *   80006530  ori r4,r0(r4),0x400 / sth at 0x780C0000 ; comm bit 26 -> DSP IRQ1
 *   80006538  sth at 0x780C0000 again                 ; the shadow, without the IRQ bit
 */
export function bankFlip(bus, descriptor, writes = []) {
  const appended = appendHalf(bus, descriptor, 0x0000, writes);
  descriptor.cursor = LIST_BASE;

  const byte = (descriptor.read8(DESCRIPTOR.handshakeByte) ^ 0x80) & 0xff;
  descriptor.write8(DESCRIPTOR.handshakeByte, byte);
  const half = (descriptor.read16(DESCRIPTOR.handshakeHalf) ^ 0x0100) & 0xffff;
  descriptor.write16(DESCRIPTOR.handshakeHalf, half);

  bus.write16(COMM_WORD, (half | 0x0400) & 0xffff);
  writes.push({ address: COMM_WORD, width: 16, value: (half | 0x0400) & 0xffff });
  bus.write16(COMM_WORD, half);
  writes.push({ address: COMM_WORD, width: 16, value: half });

  return {
    at: '0x80009050',
    appended,
    flip: { at: '0x80006500', handshakeByte: byte, handshakeHalf: half, commWrites: 2 },
  };
}

/**
 * `0x800090FC` — commit. `0x8000A948` is `stb r3,0x34A([r2+4])` and nothing else, so this is:
 *
 *   8000910c  lbz r0,0([r2+0x24]) / cmpi 3
 *   80009120  bne 0x80009134 -> [r2+0x24] != 3: the flag becomes 1
 *   80009124  bl 0x8000A948    -> == 3: the flag becomes 0 and the byte is cleared
 */
export function commitStatus(bus, state, writes = []) {
  const byte = state.commitByte & 0xff;
  const flag = byte === 3 ? 0 : 1;
  state.global.write8(FRAME.commitFlag, flag);
  if (byte === 3) state.commitByte = 0;
  return { at: '0x800090fc', commitByte: byte, flag, cleared: byte === 3, call: '0x8000a948' };
}

/**
 * `0x8000EFCC` — the header's second gate:
 *
 *   8000efcc  lwz r4,0x88(r2) / lwz r0,0x18(r4) / lwz r4,0x1c(r4)
 *   8000efdc  cmpi r0,0x100 / cmpi cr1,r4,0xC0
 *   8000efe4  bne 0x8000EFF4                       ; not (0x100, 0xC0) -> return 1
 *   8000eff0  beq cr1,0x8000EFFC                   ; the pair matches -> look at the byte
 *   8000effc  extsb / cmpi 3 / bne 0x8000F010      ; byte == 3 -> clear it, return 0
 *   8000f010  li r3,1
 *
 * `probe97` measured `[r2+0x88]`'s `+0x18`/`+0x1C` at 0 and 0 on frames 588-640, so the pair does
 * not match and the routine returns 1 - the record is appended every frame in that window.
 */
export function headerGate(state) {
  const pair = state.viewPair ?? { width: 0, height: 0 };
  if (pair.width === 0x0100 && pair.height === 0x00c0) {
    if ((state.commitByte & 0xff) === 3) {
      state.commitByte = 0;
      return { at: '0x8000efcc', pair, result: 0, cleared: true };
    }
  }
  return { at: '0x8000efcc', pair, result: 1, cleared: false };
}

/**
 * `0x8000F908` — the list header, in the `global+0x3C == 0` form (the one `probe88` measured):
 *
 *   8000f930  addic r0,0x10000,-0x1BB  -> 0xFE45
 *   8000f934.. sth at +0x0C, +0x0A, +0x06, +0x02, +0x00, +0x08, +0x04
 *   8000f958  stw r5(cursor+0x0E),0x18(desc)
 *
 * The other form (`global+0x3C != 0`, 0x8000F964) writes the same values in a different order and
 * leaves `+0x0A` alone. Only the measured one is implemented; the other is named in `unported`.
 */
export function writeHeader(bus, state, descriptor, writes) {
  if (state.global.read32(FRAME.depth) !== 0) {
    return { at: '0x8000f908', written: false, unported: ['0x8000F964: the global+0x3C != 0 form of the header'] };
  }
  const from = descriptor.cursor;
  const offset = listOffset(from);
  if (offset === null) return { at: '0x8000f908', written: false, address: from };
  const at = LIST_BASE + offset;
  for (const [delta, value] of LIST_HEADER.halfwords) {
    bus.write16(at + delta, value);
    writes.push({ address: at + delta, width: 16, value });
  }
  descriptor.cursor = (from + LIST_HEADER.bytes) >>> 0;
  return { at: '0x8000f908', written: true, address: at, bytes: LIST_HEADER.bytes };
}

/**
 * `0x80008F9C` — the record appended after the header. Sixteen bytes, and the last two words are
 * the descriptor's own `+0x10` word with bits 9-10 forced on:
 *
 *   80008fd0  and   r11,r0,0xFFFFF9FF      ; r0 = desc+0x10
 *   80008fe0  ori   r11,r11,0x0400         ; when r4 != 0x80000000, and r4 is 0xFFFF
 *   80008ff4  ori   r11,r11,0x0200         ; when r3 != 0x80000000
 *   80009000  sth   r4(0xFFFF),0x06 / sth r6(1),0x00
 *   8000900c  rlwinm r4,r3,16,0,0xFFFF     ; r3 << 16 & 0xFFFF, which is 0 for every r3
 *   80009010  sth   r3,0x04 / sth r4,0x02
 *   80009018  sth   r11>>16,0x08 / sth r11,0x0A / sth r0>>16,0x0C / sth r0,0x0E
 *   80009038  stw   cursor+0x10,0x18(desc)
 */
export function writeRecord(bus, state, descriptor, writes) {
  const from = descriptor.cursor;
  const offset = listOffset(from);
  if (offset === null) return { at: '0x80008f9c', written: false, address: from };
  const at = LIST_BASE + offset;
  const r3 = state.global.read32(FRAME.listFlag) >>> 0;
  const r0 = descriptor.read32(DESCRIPTOR.statusWord) >>> 0;
  const r11 = ((r0 & 0xfffff9ff) | 0x0400 | 0x0200) >>> 0;
  const halves = [
    [0x00, LIST_RECORD.firstHalf],
    [0x02, (r3 << 16) & 0xffff],
    [0x04, r3 & 0xffff],
    [0x06, LIST_RECORD.lastHalf],
    [0x08, (r11 >>> 16) & 0xffff],
    [0x0a, r11 & 0xffff],
    [0x0c, (r0 >>> 16) & 0xffff],
    [0x0e, r0 & 0xffff],
  ];
  for (const [delta, value] of halves) {
    bus.write16(at + delta, value);
    writes.push({ address: at + delta, width: 16, value });
  }
  descriptor.cursor = (from + LIST_RECORD.bytes) >>> 0;
  return { at: '0x80008f9c', written: true, address: at, bytes: LIST_RECORD.bytes, listFlag: r3, statusWord: r0, masked: r11 };
}

/**
 * `0x80006720` — the CG handover the ISR makes on every entry, flag or no flag.
 *
 * It is the same routine the boot runs as its last init call (`0x80002294`), already ported as
 * `handoverToCg` in `boot.js` (§27): mask the CG control byte (`0x7D010007`), write zero to the 2D
 * chip's register `0x12` (`0x74000012`), then restore the byte. Reusing it keeps one
 * implementation of the address arithmetic rather than two that could drift apart.
 */
export function cgHandover(bus, state) {
  return { at: '0x80006720', ...handoverToCg(bus, state) };
}

/**
 * `0x8000202C` — one vblank.
 *
 * `state` is `{ global, descriptor, bootFlag, commitByte, viewPair, clock, cgHandover, everyFrame }`:
 * the global block, the list descriptor, `[[r2+0]]`'s word, the byte at `[r2+0x24]`, the pair at
 * `[r2+0x88]+0x18/+0x1C`, and whether the two ported-elsewhere calls should run.
 *
 * Returns what the routine did, with every write it made and every call it could not make.
 */
export function vblankFrame(bus, state) {
  const g = state.global;
  const descriptor = state.descriptor;
  const writes = [];
  const calls = [];
  const unported = [];
  const counterBefore = g.read32(FRAME.counter);
  const cursorBefore = descriptor.cursor;

  // 0x80002040: the boot's flag word at 0x80250000.
  if (!state.bootFlag) {
    const handover = state.cgHandover === false ? { at: '0x80006720', skipped: true } : cgHandover(bus, state);
    return {
      at: '0x8000202c',
      entered: false,
      reason: '[[r2+0]] == 0: 0x80002058 tail-calls 0x80006720 without touching the counter',
      counter: counterBefore,
      cursor: { before: cursorBefore, after: descriptor.cursor },
      handover,
      marker: null,
      commit: null,
      header: null,
      record: null,
      prologue: false,
      writes,
      unported,
      calls,
    };
  }

  // 0x80002050/0x80002064: the counter, then 0x80006720.
  const counter = (counterBefore + 1) >>> 0;
  g.write32(FRAME.counter, counter);
  const handover = state.cgHandover === false ? { at: '0x80006720', skipped: true } : cgHandover(bus, state);

  let builtList = false;
  let handshake = null;
  let marker = null;
  let header = null;
  let record = null;
  let commit = null;

  // 0x80002070: `mtcrf 1,r3` puts the counter's low nibble in CR7, and `bso cr7` tests bit 31.
  const even = (counter & 1) === 0;
  if (even && g.read16(FRAME.gate) === 0) {
    const decision = bankDecision(bus, descriptor);
    if (decision.result === 0) {
      handshake = bankFlip(bus, descriptor, writes);
      calls.push('0x80009050');
    } else {
      descriptor.cursor = LIST_BASE;
      handshake = { at: '0x80008f78', reset: LIST_BASE, decision };
      calls.push('0x80008f78');
    }
    marker = appendHalf(bus, descriptor, LIST_MARKER.value, writes);

    commit = commitStatus(bus, state, writes);
    calls.push('0x800090fc');

    if (g.read8(FRAME.commitFlag) !== 0) {
      header = writeHeader(bus, state, descriptor, writes);
      calls.push('0x8000f908');
      const gate = headerGate(state);
      if (gate.result !== 0) {
        record = writeRecord(bus, state, descriptor, writes);
        calls.push('0x80008f9c');
      } else {
        record = { at: '0x80008f9c', written: false, gate };
      }
      builtList = header.written;
    }
  }

  // 0x800020E8: called on every path.
  calls.push('0x8004e068');
  unported.push('0x8004E068: the every-frame routine - it reads [r2+0x564] and the 0x7D002F80 window and is not ported');

  // 0x800020EC..0x8000215C: the gate's second half.
  let prologue = false;
  let prologueCounter = g.read32(FRAME.prologueCounter);
  const gateBefore = g.read16(FRAME.gate);
  if (gateBefore === 0) {
    g.write16(FRAME.gate, 1);
    if (even) {
      prologue = true;
      prologueCounter = (prologueCounter + 1) >>> 0;
      g.write32(FRAME.prologueCounter, prologueCounter);
        calls.push('0x80001560', ...PROLOGUE_CALLS.map((address) => `0x${address.toString(16)}`));
      // 0x8000213C..0x80002154: `li r3,0x7D012F70` / `stb r4,-0x2F6A(r3)` three times, so 0x7D010006
      // takes 0, 0 and 0x80. `hornet.cpp`'s sysreg case 6 is the watchdog, bit 7 = WDTCLK, so the
      // stores are recorded and (where the port's map has no device) not performed.
      for (const value of [0, 0, 0x80]) writes.push(writeMapped(bus, WATCHDOG, value, 8));
      unported.push(
        '0x80001560 and the seven calls at 0x8000C704, 0x80027F7C, 0x8004F994, 0x8000CFE4, 0x800505FC, 0x80042FB4, 0x80089148: game code, not ported',
      );
    }
    g.write16(FRAME.gate, 0);
  }

  return {
    at: '0x8000202c',
    entered: true,
    counter: { before: counterBefore, after: counter },
    even,
    builtList,
    handshake,
    marker,
    commit,
    header,
    record,
    prologue,
    prologueCounter,
    cursor: { before: cursorBefore, after: descriptor.cursor },
    handover,
    gate: { before: gateBefore, after: g.read16(FRAME.gate) },
    writes,
    calls,
    unported,
  };
}

/**
 * The measured frame the port is compared against: `probe98` frame 590 (before) and 591 (after).
 *
 * The 32 bytes are the machine's own, read out of `0x78000000` at frame 591, and the descriptor
 * word `0x0003467B` is the `+0x10` the record ends on.
 */
export const MEASURED_FRAME = Object.freeze({
  before: Object.freeze({ frame: 590, counter: 0xffffffff, cursor: 0x78000000 }),
  after: Object.freeze({ frame: 591, counter: 0x00000000, cursor: 0x78000020 }),
  bytes: Object.freeze([
    0x00, 0x02, 0x00, 0x03, 0x01, 0x00, 0x00, 0xc0, 0x01, 0x00, 0x00, 0xc0, 0xfe, 0x45, 0xfe, 0x45,
    0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0x00, 0x03, 0x46, 0x7b, 0x00, 0x03, 0x46, 0x7b,
  ]),
  statusWord: 0x0003467b,
  /** `probe96` frames 594-619: the counter and the second gate's counter, frame by frame. */
  parity: Object.freeze([
    Object.freeze([0x03, 0x01]),
    Object.freeze([0x04, 0x02]),
    Object.freeze([0x05, 0x02]),
    Object.freeze([0x06, 0x03]),
    Object.freeze([0x07, 0x03]),
    Object.freeze([0x08, 0x04]),
    Object.freeze([0x09, 0x04]),
    Object.freeze([0x0a, 0x05]),
    Object.freeze([0x0b, 0x05]),
    Object.freeze([0x0c, 0x06]),
    Object.freeze([0x0d, 0x06]),
    Object.freeze([0x0e, 0x07]),
    Object.freeze([0x0f, 0x07]),
    Object.freeze([0x10, 0x08]),
    Object.freeze([0x11, 0x08]),
    Object.freeze([0x12, 0x09]),
    Object.freeze([0x13, 0x09]),
    Object.freeze([0x14, 0x0a]),
    Object.freeze([0x15, 0x0a]),
    Object.freeze([0x16, 0x0b]),
    Object.freeze([0x17, 0x0b]),
    Object.freeze([0x18, 0x0c]),
    Object.freeze([0x19, 0x0c]),
    Object.freeze([0x1a, 0x0d]),
    Object.freeze([0x1b, 0x0d]),
    Object.freeze([0x1c, 0x0e]),
  ]),
});

/** A fresh frame state for a bus: the descriptor starts as `0x800090BC` leaves it. */
export function createFrameState(global, options = {}) {
  const descriptor = new ListDescriptor();
  // 0x800090BC: `stw 0x000306F9,0x10` / `stw 0,0x1C` / `stw 0,0x14` / `stw 0x78000000,0x18`.
  descriptor.write32(DESCRIPTOR.statusWord, 0x000306f9);
  descriptor.write32(0x1c, 0);
  descriptor.write32(0x14, 0);
  descriptor.cursor = LIST_BASE;
  return {
    global,
    descriptor,
    bootFlag: options.bootFlag ?? 1,
    commitByte: options.commitByte ?? 0,
    viewPair: options.viewPair ?? { width: 0, height: 0 },
    clock: options.clock ?? { us: 0 },
  };
}

/**
 * The port's real bus (`sysreg.js`'s `createBusStub`) seen through the five accesses the frame path
 * makes. The stub already routes `0x78000000`/`0x780C0000` to its own `CgBoard` and
 * `0x7D010000-0x7D01FFFF` to the sysreg handlers, so nothing here re-implements a window; it only
 * adds `board`, which the handshake reads the ack byte from.
 */
export function frameBusFrom(bus) {
  return {
    board: bus.cgboard,
    read8: (address) => bus.read8(address),
    read16: (address) => bus.read16(address),
    write8: (address, value) => bus.write8(address, value),
    write16: (address, value) => bus.write16(address, value),
    write32: (address, value) => bus.write32(address, value),
  };
}

/**
 * The frame state the boot leaves behind, taken from the boot's own settings object.
 *
 * `bootFlag` is `1` because `0x800022A8` is `li r0,1` / `stw r0,0(r31)` with `r31 = [r2+0]` =
 * `0x80250000`, the last write before the machine settles into `0x800022B0`. That word sits four
 * bytes below the modelled global block (`0x80250004`), so the port reports it rather than storing
 * it; `commitByte` and `viewPair` are the two measured zeroes `0x800090FC` and `0x8000EFCC` read.
 */
export function frameStateFromBoot(settings, options = {}) {
  return createFrameState(settings.global, { bootFlag: options.bootFlag ?? 1, ...options });
}

/**
 * Drive frames on the port's real bus, at the machine's own cadence.
 *
 *   const runner = createFrameRunner(bus, settings);
 *   runner.advance(17_120);   // one frame's worth of time -> exactly one EXT0 delivery
 *   runner.runFrames(4);      // four frames, timed by vblank.js rather than by the caller
 *   runner.vblank();          // a single delivery now, for probes and negative tests
 *
 * `advance(us)` asks the clock how many vblanks fell inside that span and delivers one EXT0 per
 * vblank, so a 50 ms step yields the two or three frames that were due in it and a step shorter
 * than the period yields none. The caller supplies elapsed time; `vblank.js` decides when a frame
 * starts.
 */
export function createFrameRunner(bus, settings, options = {}) {
  const frameBus = frameBusFrom(bus);
  const state = frameStateFromBoot(settings, options);
  const clock = options.clock ?? createVblankClock();
  const exisr = options.exisr ?? EXT0_BIT;
  const runner = {
    bus: frameBus,
    state,
    clock,
    vblank(pending = exisr) {
      return dispatchExternal(frameBus, state, pending);
    },
    advance(us) {
      const due = advanceClock(clock, us);
      // `index` is the clock's frame number; `frame` is the dispatch's own result, which is a
      // `vblankFrame` report and keeps its name.
      const frames = due.map(({ frame: index, atUs }) => ({
        index,
        atUs,
        ...dispatchExternal(frameBus, state, exisr),
      }));
      return {
        clock: { nowUs: clock.nowUs, nextVblankUs: clock.nextVblankUs, delivered: clock.delivered },
        frames,
      };
    },
    runFrames(count) {
      return runner.advance(count * clock.periodUs);
    },
  };
  return runner;
}
