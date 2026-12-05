/**
 * `0x800A6AF4` - the init call at `0x8000226C`: the display timing choice, and the routine it would
 * reach on a cabinet whose mode byte selects it.
 *
 * The whole of the routine is five instructions:
 *
 *   800a6af4  lwz   r4,0x0004(r2)   ; the global block
 *   800a6af8  li    r3,0x00004B00   ; the argument the other routine expects
 *   800a6afc  lbz   r0,0x0051(r4)   ; the cabinet's mode byte
 *   800a6b00  cmpli r0,0x0001       ; CR0
 *   800a6b04  cmpli cr1,r0,0x0002
 *   800a6b08  beq   0x800A6B10      ; CR0.EQ, r0 == 1
 *   800a6b0c  bnelr cr1             ; cr1.EQ clear, r0 != 2 -> return 0x4B00 in r3
 *   800a6b10  b     0x8004C414      ; otherwise a tail call, and its r3 is the caller's result
 *
 * So `0x8004C414` runs for a mode byte of exactly 1 or 2, and r3 = 0x4B00 is passed to it. Nothing
 * between the two tests writes r3, so the returned value is the constant on the fall-through and
 * `0x8004C414`'s result on the tail call.
 *
 * **What the cabinet does** (`probe 87`, frames 200-700): `global+0x51` is `0x00` until frame ~440
 * and `0x04` from then on, so neither test matches and the routine returns `0x4B00` without
 * reaching `0x8004C414`. `0x80002270` reads `global+0x0E` next and stores `global+0x2C = 1` only
 * when it is non-zero; the analog step at `0x80002258` leaves that byte at 0, so the store is
 * skipped too, and this call's whole effect on the machine is the return value its caller ignores.
 *
 * The mode byte is not this routine's to write. Two stores in the ROM write it:
 *
 *   800531f4-800532dc  8-entry table at [r2+0x62C]: a 7-byte signature match stores
 *                      `global+0x52 = index`, `global+0x51 = entry[4]`, `global+0x50 = entry[5]`.
 *                      **Ported** in `game-id.js` and run as the boot's `BOOT_GAME_ID` stage, on the
 *                      signature 0x800465F0 reads out of NVRAM 0x00-0x0F - which is why the selector
 *                      here is the machine's 0x04 ("GK713K*", slot 7) rather than a zero.
 *   8005c3f0-8005c400  `global+0x50..+0x52` from a record at r6+0x28..+0x2A (the JVS/cabinet read -
 *                      not ported; the boot reaches the table instead)
 *
 * `0x8004C414`, the branch not taken here, is the display timing setup:
 *
 *   8004c414  li r0,0x00070000 / addic r0,r0,0x0800   ; 0x70800 = 460800
 *   8004c41c  divwu r0,r0,r3                          ; / 0x4B00 = 1
 *   8004c420  addic r3,r0,-0x0001                     ; the divisor's quotient - 1
 *   8004c428  addic r5,r0(0x40000000),-0x0040         ; r5 = 0x3FFFFFC0
 *   8004c430  stb (r3>>8),0x0044(r5) / 8004c438 stb r3,0x0045(r5)
 *   8004c43c  stb 0x08,0x0046(r5) / 8004c444 stb 0x00,0x0047(r5)
 *   8004c44c  stb 0x80,0x0048(r5) / 8004c458 stb 0xC0,0x0042(r5)
 *   8004c45c  lbz r0,0x0049(r5) / ori 0x0078 / stb 0x0040(r5)
 *   8004c478  lbz r0,0x0007(global) / ori 0x0018 / stb 0x0007(global)
 *   8004c488  stb r0,0x7D010007                       ; the CG control register
 *
 * i.e. it writes six timing bytes at `0x3FFFFFC0+0x40..0x48` and sets bits 3 and 4 of the CG control
 * byte. That window is the CPU's own internal register space, which `sysreg.js` deliberately leaves
 * unmapped (§15 of `boot-handshake.md` for the same decision about the 403GA's serial port at
 * `0x40000000`), and the cabinet never enters it, so this module reports the branch and names the
 * routine rather than inventing a model for hardware the port has no window for.
 */

/** `global+0x51`: the mode byte the dispatcher reads (`lbz r0,0x0051(r4)`). */
export const DISPLAY_MODE_SELECTOR = 0x51;

/** The two mode values that reach `0x8004C414` (`cmpli r0,1` / `cmpli cr1,r0,2`). */
export const DISPLAY_MODE_TAIL_CALLS = Object.freeze([1, 2]);

/** `li r3,0x00004B00`: passed to `0x8004C414`, and returned as it stands on the other path. */
export const DISPLAY_TIMING_ARGUMENT = 0x4b00;

/** The routine the two modes reach. */
export const DISPLAY_TIMING_ROUTINE = 0x8004c414;

/** `0x40000000 - 0x40`: the base `0x8004C414` writes its timing bytes from. */
export const DISPLAY_TIMING_BASE = 0x3fffffc0;

/**
 * `0x800A6AF4` over `state.global`.
 *
 * `tailCall` is the routine id r3 would reach (null when the branch is not taken), and `value` is
 * what the routine leaves in r3 on that path: 0x4B00 when it falls through, and unknown when it
 * tail-calls, because that is `0x8004C414`'s result and the port does not run it.
 */
export function selectDisplayTiming(state) {
  const selector = state.global.read8(DISPLAY_MODE_SELECTOR);
  const taken = DISPLAY_MODE_TAIL_CALLS.includes(selector);
  return {
    at: '0x800a6af4',
    selector,
    modes: DISPLAY_MODE_TAIL_CALLS,
    argument: DISPLAY_TIMING_ARGUMENT,
    tailCall: taken ? DISPLAY_TIMING_ROUTINE : null,
    value: taken ? null : DISPLAY_TIMING_ARGUMENT,
    unported: [
      '0x8004c414: the display timing setup the mode bytes 1 and 2 reach - it writes 0x3FFFFFC0+0x40..0x48 (the CPU-internal register space, deliberately unmapped like 0x40000000) and sets bits 3-4 of the CG control byte; no measured cabinet takes this path',
      '0x8005c3f0-0x8005c400: the other writer of global+0x50..+0x52 (the JVS record at r6+0x28..+0x2A); the boot reaches the cabinet table instead, which `game-id.js` ports',
    ],
  };
}
