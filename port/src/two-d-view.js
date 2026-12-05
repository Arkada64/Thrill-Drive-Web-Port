/**
 * `0x800282D0` - the boot's 2D view: unit zoom at (-0x290, -0x1B0), written to the global
 * block's geometry halfwords and then, through the read-backs, to the K037122 register file.
 *
 * Its only caller in the image is the init call at `0x80002288` (searched: every `bl` whose
 * target is this address). The routine, 0x800282D0-0x800283F8:
 *
 *   800282d0  li    r0,0x00010000                  ; the bias for the two offsets
 *   800282d4  addic r3,r0,-0x01B0                    r3 = 0xFE50 = -0x1B0
 *   800282d8  addic r0,r0,-0x0290                    r0 = 0xFD70 = -0x290
 *   800282dc  lwz   r11,0x0004(r2)                    r11 = the global block
 *   800282e0  lwz   r4,0x0318(r2)                     r4 = [r2+0x318]
 *   800282e4  lwz   r8,0x030C(r2)                     r8 = [r2+0x30C]
 *   80028308  li    r10,0
 *   800282f0  sth   r0,0x0330(r11)                   global+0x330 = 0xFD70
 *   800282f4  lhz   r31,0x0330(r11)                   and read back
 *   800282f8  sth   r3,0x0332(r11)                   global+0x332 = 0xFE50
 *   800282fc  lhz   r29,0x0332(r11)
 *   80028300  lhz   r7,0x0330(r11)
 *   80028304  lhz   r9,0x0332(r11)
 *   80028308  sth   r10,0x0334(r11)                   global+0x334 = 0
 *   8002830c  li    r12,0x1000
 *   80028310  lhz   r30,0x0334(r11)
 *   80028314  sth   r12,0x0336(r11)                    global+0x336 = 0x1000
 *   8002831c  lhz   r5,0x0336(r11)
 *   80028320  sth   r12,0x0338(r11)                    global+0x338 = 0x1000
 *   80028328  lhz   r0,0x0338(r11)
 *   80028330  sth   r10,0x033A(r11)                    global+0x33A = 0
 *   80028334  li    r3,0x74000000
 *   80028338  lwz   r4,0x02A4(r2)                      r4 = [r2+0x2A4]
 *   8002833c  lhz   r6,0x033A(r11)
 *   80028368  addic r3,r3,-0x4070                      r3 = 0x73FFBF90
 *   8002836c  sth   r31,0x0000(r4)                     [0x2A4]+0 = 0xFD70
 *   80028370  sth   r31,0x4090(r3)                      0x74000020 = 0xFD70
 *   80028374  lha   r0,0x0002(r4)
 *   8002837c  sth   r0,0x4092(r3)                       0x74000022 = 0xFE50
 *   80028380  lha   r0,0x0004(r4)
 *   80028388  sth   r0,0x4094(r3)                       0x74000024 = 0
 *   8002838c  lha   r0,0x0006(r4)
 *   80028394  sth   r0,0x4096(r3)                       0x74000026 = 0x1000
 *   80028398  lha   r0,0x0008(r4)
 *   800283a0  sth   r0,0x4098(r3)                       0x74000028 = 0x1000
 *   800283a4  lha   r0,0x000A(r4)
 *   800283ac  sth   r0,0x409A(r3)                       0x7400002A = 0
 *   800283b0  lhz   r3,0x0340(r11) / lhz r0,0x0346(r11)   global+0x340 / +0x346
 *   800283bc  sth   r3,0x0012(r4) / sth r0,0x0010(r4)     into the 0x2A4 record
 *   800283c4  sth   r12,0x0020(r4) / sth r12,0x001E(r4)   0x1000 each
 *   800283f0  ... the rest of the record and both pointers, see `unported` below
 *
 * So the hardware it touches is the K037122 register file at `0x74000020-0x7400002A`: registers
 * 0x20 (scroll X/Y) and 0x24/0x28 (the four zoom increments), set to 1.0 with the same offsets
 * the boot's config carries for X and a Y of -0x1B0. The values reach the registers *through the
 * global block* - the routine stores six halfwords at `global+0x330..0x33A`, reads all six back
 * with `lhz`, and stores those read-backs (`sth` truncates the `lha`) into the register file.
 *
 * Measured (`probe 91`, frames 590-700; `probe 92`, frame 590):
 *
 *   global+0x330  70FD 50FE 0000 0010 0010 0000   = 0xFD70 0xFE50 0 0x1000 0x1000 0
 *   regs 0x20-2A  70FD 50FE 0000 0010 0010 0000   the same six halfwords
 *   before it:    global+0x330 = 70FD 500E ... at frames 420-520 (the 2D init's config values)
 *
 * `probe 92` also shows when it runs: the values are absent at frame 500 and present at 590, and
 * the two samples are the only change in that window. Unlike the boot's 2D register block
 * (`0x80002CE4`, frame 213) and the window block (`0x80002D50`), this routine runs after the
 * console is up, so the port runs its stages in the machine's order (see `boot.js`) and the boot's
 * end state is this routine's moment - this routine's scroll in the global block *and* the register
 * file. The earlier moment frames 420/460 capture is recorded by `two-d-snapshot.js`, not
 * re-created by reordering the writers.
 */

import { K037122 } from './k037122.js';

export const TWO_D_VIEW = Object.freeze({
  at: 0x800282d0,
  /** The global block's geometry halfwords the registers are copied through. */
  global: 0x330,
  /** The register file's first halfword: 0x74000020, the scroll pair. */
  regs: 0x20,
  /** The six halfwords, in the order the routine stores them. */
  values: Object.freeze([0xfd70, 0xfe50, 0x0000, 0x1000, 0x1000, 0x0000]),
});

/**
 * The routine's body: write the global block, read it back, write the read-backs to the chip.
 *
 * The read-back is the routine's own, not a shortcut: `0x800282F4-0x8002833C` is six `lhz`
 * against `global+0x330..0x33A`, and every value the register file receives comes out of those
 * (`sth r31,0x4090(r3)` after `lhz r31,0x0330(r11)`). A global block that dropped a write would
 * put the same wrong value in the registers on the machine, so the port reads it back the same way.
 */
export function program2dView(bus, state) {
  const base = K037122.base;
  const readBack = new Array(TWO_D_VIEW.values.length);
  for (let i = 0; i < TWO_D_VIEW.values.length; i += 1) {
    const at = TWO_D_VIEW.global + i * 2;
    state.global.write16(at, TWO_D_VIEW.values[i]);
    readBack[i] = state.global.read16(at);
  }

  const regs = [];
  for (let i = 0; i < readBack.length; i += 1) {
    const value = readBack[i] & 0xffff;
    bus.write16(base + TWO_D_VIEW.regs + i * 2, value);
    regs.push(bus.read16(base + TWO_D_VIEW.regs + i * 2));
  }

  const dwords = {};
  for (const offset of [0x20, 0x24, 0x28, 0x2c]) {
    dwords[offset] = bus.read16(base + offset) * 0x10000 + bus.read16(base + offset + 2);
  }

  return {
    at: '0x800282d0',
    global: readBack,
    regs,
    dwords,
    unported: [
      '0x800282e0-0x80028330 and 0x80028340-0x800283f0: the copies into the game heap at [r2+0x2A4], [r2+0x30C] and [r2+0x318] - the port has no storage for those allocations. Probe 92 at frame 590 reads [r2+0x2A4] as 70FD 50FE 0000 0010 0010 0000 70FD 50FE C800 02EA ... 0010 0010, so +8/+9 are already 0xC800/0x02EA when it lands, and [r2+0x318]+0 as 0x0100 with +0x0C = 0x0200, i.e. the frame code writes the same structures',
      '0x80028378 / 0x80028384: [r2+0x2B0] and [r2+0x2B4] = [r2+0x2B8], a pointer chain into that heap rather than a device',
      '0x800283b0-0x800283c0: global+0x340/+0x346 into the same record, which the port does not carry',
    ],
  };
}
