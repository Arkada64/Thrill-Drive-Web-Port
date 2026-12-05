/**
 * A snapshot of the 2D chip's state at one moment of the boot.
 *
 * The boot's writers run in the machine's order - the 2D register and window blocks at frame 213,
 * the console at 352-372, then the init calls at 440-557 (`0x8000225C`'s clears and `0x80002288`'s
 * view among them) - so the register file, the tile RAM and the char banks each end at the last
 * writer, which is a moment *after* the compared frames 420 and 460. A reader that wants the frame
 * the capture shows cannot mix the boot's end state with anything: it has to read one moment.
 *
 * That moment is the end of the console stage, before the first init call: at frames 420/460 the
 * machine holds `70FD 500E` in the scroll pair (probe 94: unchanged from frame 214, and probe 91 at
 * frames 420-460) and zeros at `global+0x330` (probe 91: the geometry only arrives at ~470 with
 * `0x80050A28`, then `0x80002288` writes `50FE` at ~580). So the snapshot carries the register
 * file, tile RAM, every char bank and the global geometry together, captured in one call.
 */

import { K001604Ram } from './k001604-mem.js';
import { K001604RegFile } from './k001604.js';

/** The register window the routine files read: 0x74000000-0x740000FF. */
export const REGISTER_BYTES = 0x100;

/** The global block's geometry halfwords, `global+0x330..0x33A`. */
export const GLOBAL_GEOMETRY = 0x330;
export const GLOBAL_GEOMETRY_WORDS = 6;

export function capture2d(bus, state) {
  const regs = new Uint16Array(REGISTER_BYTES / 2);
  for (let i = 0; i < regs.length; i += 1) regs[i] = bus.k001604.read16(i * 2);
  const global = new Uint16Array(GLOBAL_GEOMETRY_WORDS);
  for (let i = 0; i < global.length; i += 1) {
    global[i] = state.global.read16(GLOBAL_GEOMETRY + i * 2);
  }
  return {
    regs,
    global,
    tile: bus.vram.tile.slice(),
    char: bus.vram.char.map((bank) => bank.slice()),
    charBank: bus.vram.charBank,
  };
}

/** A renderer's view of the snapshot: the same classes the live bus hands a caller. */
export function restore2d(snapshot) {
  const regs = new K001604RegFile();
  for (let i = 0; i < snapshot.regs.length; i += 1) regs.write16(i * 2, snapshot.regs[i]);
  const vram = new K001604Ram();
  vram.tile.set(snapshot.tile);
  snapshot.char.forEach((bank, index) => vram.char[index].set(bank));
  vram.charBank = snapshot.charBank;
  return { regs, vram };
}
