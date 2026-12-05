/**
 * The CG board's view setup: `FUN_00006810`, `FUN_00006640` and the config block between them.
 *
 * §27 of `tools/ghidra/boot-handshake.md` left the boot's `global+0x0B` at 0 because the routine
 * that sets it was unported. This module is that routine plus the one that publishes it.
 *
 * Both run before the init calls: `probe 77` shows `global+0x0B = 0xC0` already at frame 210, and
 * the handover (`0x80006720`, frame 213) copies it to the CG control register.
 *
 * The caller in the image is one message routine, whose argument setup is entirely literals:
 *
 *   800a9d24  li   r9,0xFFFFFD70 / li r7,0x0E50    ; scroll X, Y into stack slots
 *   800a9d2c  li   r8,0xFFFFFFFA / li r10,1
 *   800a9d34  li   r11,0x1A      / li r12,0x19
 *   800a9d3c  stw  r9,0x3C(r1) / ... 0x40, 0x44, 0x48, 0x38, 0x4C
 *   800a9d54  li   r3,0x200      ; arg1  800a9d58  li r4,0x180   ; arg2
 *   800a9d5c  li   r5,0x18       ; arg3  800a9d60  li r6,0x284   ; arg4
 *   800a9d64  li   r7,0x28       ; arg5  800a9d68  li r8,0x30    ; arg6
 *   800a9d6c  li   r9,0x1AC      ; arg7  800a9d70  li r10,6      ; arg8
 *   800a9d74  bl   0x80006810
 *   800a9d84  bl   0x80006640    ; (global+0x308, mode 0)
 *   800a9d8c  bl   0x800065E4    ; (0)
 *   800a9d90  bl   0x80006768    ; the 2D register blocks
 */

import { CG_CONTROL } from './k001604-init.js';
import { TWO_D_CONFIG } from './k037122.js';

/** The ten arguments the boot's call site passes, in the order `0x80006810` takes them. */
export const CG_VIEW_ARGS = Object.freeze({
  width: 0x200,
  height: 0x180,
  mode: 0x18,
  x1: 0x284,
  y1: 0x28,
  y0: 0x30,
  z1: 0x1ac,
  z0: 0x06,
  /** Stack words the caller stores and the routine reads out of its own frame. */
  scrollX: 0xfffffd70,
  scrollY: 0x00000e50,
  slope: 0xfffffffa,
  flag: 0x00000001,
  depthLimit: 0x1a,
  last: 0x19,
});

/**
 * `FUN_00006640` - publish the CG mode.
 *
 *   80006658  bl    0x80001378     ; r3 = mfdcr exier      (0x80001378: `mfdcr r3,exier`)
 *   80006660  and   r3,r29,0xFFFFFFEF
 *   80006664  bl    0x80001380     ; mtdcr exier,r3        (0x80001380: `mtdcr exier,r3`)
 *   80006670  lbz   r0,0x0B(global)
 *   80006678  andi. r0,r0,0x00CF   ; clear bits 4-5
 *   8000667c  stb   r0,0x0B(global)
 *   80006680  lbz   r0,0x0B(global)
 *   80006688  or    r0,r0,r6       ; r6 = (arg2 << 4) & 0xFFFFFFF0
 *   8000668c  stb   r0,0x0B(global)
 *   800066a0  stw   r30,0x0(descriptor)   ; arg1 into [[r2+8]]
 *   800066a8  stb   r10,-0x2F69(r6) ; 0x7D010007 = global+0x0B
 *   800066ac  stw   r5,0x8(cfg)     ; cfg+0x08 = arg2 & 1
 *   800066b0  bl    0x80001380      ; mtdcr exier, the saved value
 *
 * The DCR work is around bit 4 of EXIER (external interrupt enable). The port has no DCR file - it
 * does not model interrupts at all - so that part is recorded and not performed, which is stated
 * here rather than quietly dropped.
 */
export function applyCgMode(bus, state, options) {
  const { descriptor, config, mode, exier } = options;
  const before = state.global.read8(0x0b);
  const value = ((before & 0xcf) | ((mode << 4) & 0xf0)) & 0xff;
  state.global.write8(0x0b, value);
  bus.write8(CG_CONTROL, value);
  if (config) config.write32(0x08, mode & 1);
  return {
    exier: { read: exier ?? null, masked: exier === undefined ? null : exier & ~0x10, restored: exier ?? null },
    global0b: { before, after: value },
    descriptor: descriptor ?? null,
    config08: mode & 1,
    cgControl: value,
  };
}

/**
 * `FUN_00006810` - fill the 2D config block and set the CG mode bits.
 *
 * The store section, in the routine's own order:
 *
 *   80006848  stw  r3,0x0C(cfg)      ; cfg+0x0C = the timebase
 *   80006858  addic r4,r3,0x3F / srawi r7,r4,6 / addze
 *   8000685c  addic r3,r4,0x0F / srawi r3,r3,4 / addze
 *   80006874  mullw r3,r7,r3 / srawi r3,r3,1 / addze / extsh
 *   800068c8  sth  r3,0x2C(cfg)      ; 0x0060 for the boot's arguments
 *   800068d0  stw  r4,0x20(cfg)      ; 0xFFFFFD70, scroll X
 *   800068d4  sth  r3,0x1E(cfg)      ; 0x1A
 *   800068e0  stw  r3,0x24(cfg)      ; 0x00000E50, scroll Y
 *   800068e8  sth  r24,0x10(cfg)     ; 0x200
 *   800068ec  sth  r25,0x12(cfg)     ; 0x180
 *   800068f0  sth  r27,0x14(cfg)     ; 0x284
 *   800068f4  sth  r28,0x16(cfg)     ; 0x28
 *   800068f8  sth  r29,0x18(cfg)     ; 0x30
 *   800068fc  sth  r30,0x1A(cfg)     ; 0x1AC
 *   80006900  sth  r23,0x1C(cfg)     ; 0x06
 *   80006904  ori  r9,r26,0xC0
 *   80006908  sth  r4,0x28(cfg)      ; 0xFFFA
 *   8000690c  sth  r3,0x2A(cfg)      ; 0x0001
 *   80006910  bge  cr7,...           ; r8 = 0x800 - ((0x1FF - 3*hw) << 4), negative here
 *   80006914  li   r3,0x100 / sth r3,0x2E(cfg)
 *   80006940  stb  r9,0x0B(global)   ; (r26 | 0xC0)
 *   80006950  ori  r3,r3,0x20        ; r3 = global+0x0B
 *   8000695c  stb  r3,-0x2F69(r26)   ; 0x7D010007 = (global+0x0B) | 0x20
 *   80006958  sth  r7,0x30(cfg)      ; 8, the height in 64-pixel units
 *   80006948  sth  r4,0x32(cfg)      ; 0x19
 *
 * `r26` is the mode, chosen by three compares on arg3 (0x18 at the boot's call site):
 *
 *   80006870  cmpi cr1,r26,0x0F / beq -> r26 = 0x0C
 *   800068a4  cmpi r26,0x18     / beq -> r26 = 0x00
 *   800068a8  cmpi cr6,r26,0x1F / bne -> keep  / else r26 = 0x04
 *
 * 0x18 takes the second branch, so `global+0x0B = 0xC0` - which is what `probe 77` reads and what
 * the handover then copies to the CG control register.
 *
 * Not ported, and reported rather than skipped: the two delay loops after the stores
 * (0x80006960-0x800069D0, six and then three 0x7D00-tick waits with `0x80004778` in between) and the
 * CG shared-RAM word at 0x780C7EC0 they write 0, 0 and 1 through. The config block itself is not
 * modelled as storage either: the values this routine computes are compared against `TWO_D_CONFIG`
 * - the numbers `probe 74` read at frame 213 - and the 2D stages keep using those.
 */
export function configureView(bus, state, clock = { us: 0 }, args = CG_VIEW_ARGS) {
  const cfg = {
    0x0c: clock.us ?? 0,
    0x10: args.width,
    0x12: args.height,
    0x14: args.x1,
    0x16: args.y1,
    0x18: args.y0,
    0x1a: args.z1,
    0x1c: args.z0,
    0x1e: args.depthLimit,
    0x20: args.scrollX,
    0x24: args.scrollY,
    0x28: args.slope,
    0x2a: args.flag,
    0x32: args.last,
  };

  // 80006858-80006880: the height in 64-pixel units, the width in 16-pixel units, their product
  // halved - with the same signed rounding the ROM's srawi/addze pairs do.
  const half = (value) => (value < 0 ? -((-value) >> 1) : value >> 1);
  const units = (value, shift) => (value + (1 << shift) - 1) >> shift;
  const rows = units(args.width, 6);
  const columns = units(args.height, 4);
  cfg[0x30] = rows;
  cfg[0x2c] = half(rows * columns) & 0xffff;

  // 80006884-80006910: 0x800 - ((0x1FF - 3*hw) << 4); the boot's arguments make it negative, which
  // takes the `li r3,0x100` branch.
  const scaled = ((0x1ff - 3 * (cfg[0x2c] << 16 >> 16)) << 4) & 0xfffffff0;
  const tail = (0x800 - scaled) | 0;
  cfg[0x2e] = tail < 0 ? 0x100 : scaled === 0 ? 0x100 : (scaled & 0xffff);

  // 80006870-800068C0: the mode selector.
  const mode = args.mode;
  const selected = mode === 0x0f ? 0x0c : mode === 0x18 ? 0x00 : mode === 0x1f ? 0x04 : mode;

  const before = state.global.read8(0x0b);
  const value = (selected | 0xc0) & 0xff;
  state.global.write8(0x0b, value);
  bus.write8(CG_CONTROL, (value | 0x20) & 0xff);

  const matches =
    cfg[0x10] === TWO_D_CONFIG.window[0x10] &&
    cfg[0x12] === TWO_D_CONFIG.window[0x12] &&
    cfg[0x14] === TWO_D_CONFIG.window[0x14] &&
    cfg[0x16] === TWO_D_CONFIG.window[0x16] &&
    cfg[0x18] === TWO_D_CONFIG.window[0x18] &&
    cfg[0x1a] === TWO_D_CONFIG.window[0x1a] &&
    cfg[0x1c] === TWO_D_CONFIG.window[0x1c] &&
    cfg[0x1e] === TWO_D_CONFIG.window[0x1e] &&
    (cfg[0x20] & 0xffff) === (TWO_D_CONFIG.scrollX & 0xffff) &&
    (cfg[0x24] & 0xffff) === (TWO_D_CONFIG.scrollY & 0xffff);

  const mode0 = applyCgMode(bus, state, {
    descriptor: undefined,
    config: null,
    mode: 0,
    exier: state.exier,
  });

  return {
    config: cfg,
    computed: { rows, columns, half: cfg[0x2c], scaled, tail, mode: selected },
    matchesTwoDConfig: matches,
    global0b: { before, after: value },
    cgControl: (value | 0x20) & 0xff,
    publish: mode0,
    unported: [
      '0x80006960-0x800069D0 (three 0x7D00-tick waits with 0x80004778 between them)',
      '0x780C7EC0 (CG shared RAM, written 0, 0, 1 around those waits)',
      '0x80001378/0x80001380 (EXIER DCR bit 4, no DCR file in the port)',
    ],
  };
}
