/**
 * The 2D init: `0x80050A28`, the boot's call at `0x8000225C`.
 *
 * It is *not* register programming, and that is worth stating because the call's position suggests
 * otherwise: the k037122 register file at 0x74000000-0x740000FF is already loaded when this runs
 * (`probe52` reads 0x0283 / 0x002D / 0x01AB there at frame 300, hundreds of frames before the call)
 * and this routine never touches it. What it does is RAM, font and display-list work:
 *
 *   80050a38  bl 0x80050b6c          ; twelve geometry halfwords into [global+0x330..0x348]
 *   80050a40  memset32(0x74038000, 0x2000)
 *   80050a54  memset32(0x74020000, 0x6000)     ; together: all 128 KB of tile RAM
 *   80050a6c  sth  r27,[0x74010032]            ; bank select 0
 *   x4        memset32(0x74040000, 0x10000)    ; 256 KB of char RAM per pass
 *             odd passes kick the watchdog (0x7D010006 = 0,0,0x80)
 *             sth r27,[0x74010032]             ; bank = pass + 1
 *   80050ab4  bl 0x80050ce8          ; font bitplanes into char RAM (source [r2+0x59C])
 *   80050ab8  bl 0x80050c1c          ; nibble-expanded glyphs (table [r2+0x598])
 *   80050abc  bl 0x80050bd4          ; five constants into tile RAM
 *   80050ac8  lhz  r7,[global+0x340] -> sth [0x74010030]
 *   80050ad4  sth  3,[global+0x344]  -> sth [0x74010034]
 *   80050ae0  sth  1,[0x74010062]
 *   80050ae4  bl 0x8000a980          ; an assert: udelay(0x4B4B40) forever if it fails
 *   80050ae8  bl 0x80008f78          ; the display-list descriptor gets 0x78000000 in +0x18
 *   80050aec  bl 0x8000a5cc          ; seed the display list into CG shared RAM
 *   80050af0  bl 0x800090a8          ; ... and drain it (loop until it returns 0)
 *   80050b08  bl 0x80009050          ; ... and finish it
 *   80050b0c  lhz  r8,[[r2+8]+0x26] / ori 0x10 / sth back / sth low half to 0x780C0000
 *   80050b34  bl 0x800065e4          ; CG control: ([global+0x0B] & 0xFE) to 0x7D010007
 *   80050b38  bl 0x8000a964          ; [global+0x304] = 0
 *   80050b40  bl 0x8000a948          ; [global+0x34A] = 1
 *
 * `memset32` is `0x80034040`, and it counts *words*, not bytes:
 *
 *   80034044  mtctr r4
 *   80034048  addic r3,r3,0xfffffffc
 *   80034054  stwu  r4,[r3+4]        ; r4 = 0, one word per iteration
 *   80034058  bdnz  0x80034054
 *
 * Measured against the machine (`probe52`, after the boot): the twelve geometry halfwords read
 * 0xFD70, 0x0E50, 0, 0x1000, 0x1000, 0, 0, 0, 0xEA02, 0, 3, 0xC8, 0 - the constants below, with
 * global+0x344 and global+0x34A written by this routine rather than by 0x80050B6C, and one
 * discrepancy: global+0x332 measures 0xFE50 where this routine stores 0x0E50, so something later
 * sets bit 15 (not established what). The five tile-RAM control words read back exactly as
 * written, and the CG shared RAM that was all zero at frame 300 holds a display list by frame 700.
 *
 * The four control-window writes (0x74010030/32/34/62) read back as zero on MAME, because
 * `hornet_map` has no handler for 0x74010000-0x7401FFFF at all: the CG view maps registers,
 * tile RAM and char RAM, and this window falls in the view's hole. That also corrects the port's
 * earlier note that the game never writes the palette window - it does, exactly these four words.
 */

import { CHAR_BANK_REG, CHAR_BANKS, CHAR_RAM, PALETTE_RAM, TILE_RAM } from './k001604-mem.js';
import { SYSREG_WRITE } from './sysreg.js';
import { WATCHDOG } from './timing.js';

/** `sysreg_w` case 7: the CG Control Register (EXRES/EXID, clock select, IRQ0 clear). */
export const CG_CONTROL = SYSREG_WRITE.base + 0x7;

/** The control window the routine writes: palette space in the port, a hole in MAME's map. */
const CONTROL_BASE = PALETTE_RAM.base;

/**
 * `0x80050B6C`, in the order the routine stores them: twelve halfwords of 2D geometry.
 *
 * 0xFD70 and 0xEA02 are negative as 16-bit values (-656 and -5630), so the pair reads as the
 * screen origin; 0x1000 twice, 0xC8 = 200, and zeros elsewhere. What each field means is not
 * established - the port stores them where the ROM stores them and reads them back for the two
 * register writes that follow.
 */
export const GEOMETRY = Object.freeze([
  { offset: 0x330, value: 0xfd70 },
  { offset: 0x340, value: 0xea02 },
  { offset: 0x342, value: 0x0000 },
  { offset: 0x344, value: 0x0000 },
  { offset: 0x346, value: 0x00c8 },
  { offset: 0x332, value: 0x0e50 },
  { offset: 0x334, value: 0x0000 },
  { offset: 0x336, value: 0x1000 },
  { offset: 0x338, value: 0x1000 },
  { offset: 0x33a, value: 0x0000 },
  { offset: 0x33c, value: 0x0000 },
  { offset: 0x348, value: 0x0000 },
]);

/**
 * `0x80050BD4` — five stores into tile RAM, in the order they happen:
 *
 *   80050bdc  addic r0,r0,0xfffffffe   ; 0x10000 - 2 = 0xFFFE, `addic` wraps
 *   80050be4  stw   r0,[0x74038004]    ; 0xFFFE
 *   80050bec  li    r0,0x3e   / stw [0x74038404]
 *   80050bf4  li    r0,0x7c0  / stw [0x74038804]
 *   80050bfc  li    r0,0x7fe  / stw [0x74038c04]
 *   80050c04  stw   r0,[0x74038008]    ; 0
 *
 * They sit 0x400 apart in the last 32 KB of tile RAM, which the routine cleared a moment earlier.
 * `k001604-map.md` §6 recorded the same five words from the static side; `probe52` reads them back
 * after the boot.
 */
export const TILE_CONTROL = Object.freeze([
  { address: 0x74038004, value: 0x0000fffe },
  { address: 0x74038404, value: 0x0000003e },
  { address: 0x74038804, value: 0x000007c0 },
  { address: 0x74038c04, value: 0x000007fe },
  { address: 0x74038000, value: 0x00000000 },
  { address: 0x74038008, value: 0x00000000 },
]);

/** `0x80034040`: `words` zero words, one `stwu` per iteration. */
export function clearWords(bus, address, words) {
  for (let i = 0; i < words; i += 1) bus.write32(address + i * 4, 0);
  return words;
}

/** The three raw watchdog writes the char-RAM loop makes on its odd passes. */
function kickWatchdog(bus) {
  bus.write8(WATCHDOG, 0x00);
  bus.write8(WATCHDOG, 0x00);
  bus.write8(WATCHDOG, 0x80);
}

/**
 * The routine, minus the parts the port cannot yet run.
 *
 * `unported` lists them by address, because each needs data the port does not carry: the two font
 * expansions read 0x400 bytes of glyphs at `[r2+0x59C]` = 0x8017DD70 and a 16-entry nibble table at
 * `[r2+0x598]` = 0x8017DD20 (`probe52`), and the display-list seed goes through the descriptor at
 * `[r2+8]` into CG shared RAM. All three are one well-defined step each once that data is modelled;
 * none of them affects what this port's step writes today.
 */
export function initialise2d(bus, state) {
  // 0x80050B6C: geometry.
  for (const { offset, value } of GEOMETRY) state.global.write16(offset, value);

  // The two memsets that between them cover all of tile RAM (0x20000 bytes = 0x8000 words).
  const tileWords = clearWords(bus, 0x74038000, 0x2000) + clearWords(bus, TILE_RAM.base, 0x6000);

  // Bank select 0, then four 256 KB clears of char RAM with the bank advanced between passes.
  // The select is the halfword at 0x74000032 (K037122 register 0x30 & 7, eight banks); the bus
  // decodes it into the RAM model, so each pass clears its own 256 KB bank.
  bus.write16(CHAR_BANK_REG.address, 0);
  const banks = [0];
  let charWords = 0;
  let kicks = 0;
  for (let pass = 0; pass < 4; pass += 1) {
    charWords += clearWords(bus, CHAR_RAM.base, 0x10000);
    if (pass & 1) {
      kickWatchdog(bus);
      kicks += 1;
    }
    if (pass + 1 < 4) {
      banks.push(pass + 1);
      bus.write16(CHAR_BANK_REG.address, pass + 1);
    }
  }

  // 0x80050BD4: the tile-RAM control words.
  for (const { address, value } of TILE_CONTROL) bus.write32(address, value);

  // 0x80050AC8-0x80050AE0: two of those halfwords copied into the control window, plus a literal.
  bus.write16(CONTROL_BASE + 0x30, state.global.read16(0x340));
  state.global.write16(0x344, 3);
  bus.write16(CONTROL_BASE + 0x34, state.global.read16(0x344));
  bus.write16(CONTROL_BASE + 0x62, 1);

  // 0x800065E4 with r3 = 0: `rlwinm r0,r0,0,0x18,0x1e` keeps bits 24-30, i.e. clears the low bit.
  const cgControl = state.global.read8(0x0b) & 0xfe;
  state.global.write8(0x0b, cgControl);
  bus.write8(CG_CONTROL, cgControl);

  // 0x8000A964(0) and 0x8000A948(1).
  state.global.write32(0x304, 0);
  state.global.write8(0x34a, 1);

  return {
    tileBytes: tileWords * 4,
    // Bytes written is 1 MB; because each pass selects its own bank, that is also 1 MB of distinct
    // storage - four 256 KB char RAMs rather than one array cleared four times.
    charBytes: charWords * 4,
    charBanks: CHAR_BANKS,
    charBytesPerBank: CHAR_RAM.size,
    charBankAfter: bus.vram.charBank,
    banks,
    kicks,
    tileControl: TILE_CONTROL.length,
    controlWindow: [CONTROL_BASE + 0x30, CHAR_BANK_REG.address, CONTROL_BASE + 0x34, CONTROL_BASE + 0x62],
    cgControl,
    flags: { global304: state.global.read32(0x304), global34a: state.global.read8(0x34a) },
    unported: [
      '0x80050ce8 (font bitplanes, [r2+0x59C] = 0x8017dd70)',
      '0x80050c1c (nibble glyphs, [r2+0x598] = 0x8017dd20)',
      '0x8000a5cc/0x800090a8/0x80009050 (display list into 0x78000000)',
      '0x80050aac (comm register halfword from the [r2+8] descriptor)',
    ],
  };
}
