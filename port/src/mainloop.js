/**
 * The work queue and the main loop the boot settles into: 0x8008A71C and 0x800022B0.
 *
 * Both come straight out of the image; the addresses are from `boot-handshake.md` §8 and the
 * probe that watched the machine sit in them after boot (`probe19`, `probe25`).
 */

import { K056800 } from './sound.js';

/** Queue layout: 32 slots of 4 bytes from +0x80, head at +0x100, tail at +0x104. */
export const QUEUE_SLOTS = 32;
export const QUEUE_SLOTS_OFFSET = 0x80;
export const QUEUE_HEAD_OFFSET = 0x100;
export const QUEUE_TAIL_OFFSET = 0x104;

/**
 * How long the handler waits for the sound chip to become ready.
 *
 * From 0x80014724: `lis r6,0x2` / `addic r28,r6,0xfffff400` = 0x1F400, compared against the
 * difference of two timebase reads (`bl 0x80001528`), so the spin is bounded by 128 000 ticks.
 */
export const SOUND_TIMEOUT_TICKS = 0x1f400;

/**
 * A 32-slot ring of 32-bit command words. `tail` grows without wrapping — the ROM compares
 * `head < tail` (`cmplw r3,r0` / `bge 0x8008A770`) and masks the index when it addresses a
 * slot, so it never relies on the counters wrapping at the same moment.
 */
export function createWorkQueue() {
  return { slots: new Array(QUEUE_SLOTS).fill(0), head: 0, tail: 0 };
}

/** Queue a command word. Returns false when all 32 slots are in flight. */
export function enqueueCommand(queue, word) {
  if (queue.tail - queue.head >= QUEUE_SLOTS) return false;
  queue.slots[queue.tail & (QUEUE_SLOTS - 1)] = word >>> 0;
  queue.tail += 1;
  return true;
}

/**
 * `0x8008A71C` — dispatch one entry, if there is one.
 *
 *   8008a72c  lwz  r3,[r31+0x100]   ; head
 *   8008a730  lwz  r0,[r31+0x104]   ; tail
 *   8008a734  rlwinm r4,r3,2,0x19,0x1d   ; (head & 31) * 4
 *   8008a738  cmplw r3,r0
 *   8008a744  bge  0x8008a770       ; empty -> return
 *   8008a748  lwz  r3,[r3+0x80]     ; slot
 *   8008a74c  bl   0x800146b4       ; handler
 *   8008a758  stw  r0,[r31+0x100]   ; head++
 *
 * Returns whether an entry was dispatched. `r31` is `[r2+4]`, the boot's global block; the
 * port passes the queue object itself.
 */
export function dispatchQueue(bus, queue) {
  if ((queue.head >>> 0) >= (queue.tail >>> 0)) return false;
  soundCommand(bus, queue.slots[queue.head & (QUEUE_SLOTS - 1)]);
  queue.head += 1;
  return true;
}

/**
 * `0x800146B4` — deliver one queued command to the sound chip.
 *
 *   800146d8  srwi   r7,r3,0x18        ; word >> 24
 *   800146dc  rlwinm r6,r3,0x10,0x18,0x1f
 *   800146e0  rlwinm r9,r3,0x18,0x18,0x1f
 *   800146e8  stb    r7,[r31-0x2f50]   ; 0x7d030000 = word >> 24
 *   800146ec  stb    r6,[r31-0x2f4f]   ; 0x7d030001
 *   800146f0  stb    r9,[r31-0x2f4e]   ; 0x7d030002
 *   800146f4  stb    r3,[r31-0x2f4d]   ; 0x7d030003
 *   80014704  stb    r6,[r31-0x2f49]   ; 0x7d030007 = 0x10, sound interrupt
 *   80014738  lbz    r3,[r31-0x2f50]   ; then poll status...
 *   8001473c  rlwinm r3,r3,0,0x18,0x18 ; bit 0 of the byte (0x80)
 *
 * It waits for that bit to clear, with the 0x1F400-tick bound above, and returns without
 * complaint if the bound expires. The chip stub reads 0 there, so the poll exits on its first
 * pass — the same shape as the boot's other waits.
 *
 * Returns the number of status polls it took (0 = ready immediately).
 */
export function soundCommand(bus, word) {
  const w = word >>> 0;
  bus.write8(K056800.base + 0, (w >>> 24) & 0xff);
  bus.write8(K056800.base + 1, (w >>> 16) & 0xff);
  bus.write8(K056800.base + 2, (w >>> 8) & 0xff);
  bus.write8(K056800.base + 3, w & 0xff);
  bus.write8(K056800.base + 7, 0x10);

  let spins = 0;
  while ((bus.read8(K056800.base) & 0x80) !== 0 && spins < SOUND_TIMEOUT_TICKS) spins += 1;
  return spins;
}

/**
 * `0x800022B0` — the loop the machine never leaves:
 *
 *   800022b0  bl 0x8008a71c   ; dispatch one queue entry
 *   800022b4  b  0x800022b0
 *
 * Ported as one frame's worth of work rather than an infinite loop: the ROM's loop has no exit,
 * so a literal port would hang the page. `runFrame` drains the queue the way that loop does and
 * returns how much it did; the caller drives frames.
 */
export function runFrame(bus, queue, { maxDispatches = QUEUE_SLOTS } = {}) {
  let dispatched = 0;
  while (dispatched < maxDispatches && dispatchQueue(bus, queue)) dispatched += 1;
  return { dispatched, pending: queue.tail - queue.head };
}
