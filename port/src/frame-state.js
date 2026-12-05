/**
 * `0x800891C4` - the init call at `0x80002284`: two runtime fields of the global block cleared.
 *
 * The whole routine, and the reason there is nothing else to it:
 *
 *   800891c4  lwz r3,0x0004(r2)   ; the global block - r3 is left holding its address
 *   800891c8  li  r0,0
 *   800891cc  stw r0,0x003C(r3)   ; global+0x3C, a word
 *   800891d0  stb r0,0x0018(r3)   ; global+0x18, a byte
 *   800891d4  blr
 *
 * No hardware, no call, no branch: four instructions and a return. It leaves r3 pointing at the
 * global block, which is a register side-effect rather than a result - `0x80002288` overwrites r3
 * immediately - so the port reports no value.
 *
 * The two fields are the frame dispatcher's state, which is what makes them worth naming:
 *
 *   800891e8  lwz r3,0x002C(global) / cmpi 0 / cmpi cr1 1 / cmpi cr6 3
 *   8008922c  +0x2C == 0 -> 0x80093334, then global+0x2C = 1 and 0x8008907C
 *   80089254  +0x2C == 1 -> 0x800893FC, and global+0x2C back to 0 when it returns non-zero
 *   80089270  +0x2C == 3 -> 0x8005073C
 *   800892a0  the same dispatcher without the frame prologue, and it clears global+0x3C itself
 *
 * so `0x800891C4` is the boot's way of starting the dispatcher from a clean word and byte.
 *
 * **Measured** (`probe 88`, frames 480-700): the machine's `global+0x3C` is `0x00000000` at every
 * sample, and `global+0x18` is `0x00` until frame 590 and `0x01` from frame 592 on. The init calls
 * finish around frame 557, so at the moment this routine runs both fields are already zero and the
 * clear changes nothing; the byte the check can compare afterwards is the *main loop's* value, not
 * this routine's. The evidence for the routine's body is therefore the instruction sequence plus a
 * seeded run in `tools/verify-console.mjs`, which starts the two fields non-zero and requires them
 * cleared - not the machine's bytes, which cannot tell the two apart.
 */

/** The word the routine clears (`stw r0,0x003C(r3)`). */
export const FRAME_STATE_WORD = 0x3c;

/** The byte it clears (`stb r0,0x0018(r3)`). */
export const FRAME_STATE_BYTE = 0x18;

/**
 * `0x800891C4` over `state.global`. Returns what each field held before the clear, so a caller can
 * see whether the routine actually changed anything - on the measured cabinet it does not, and the
 * boot's own state carries that in `detail`.
 */
export function clearFrameState(state) {
  const before = {
    word: state.global.read32(FRAME_STATE_WORD),
    byte: state.global.read8(FRAME_STATE_BYTE),
  };
  state.global.write32(FRAME_STATE_WORD, 0);
  state.global.write8(FRAME_STATE_BYTE, 0);
  return {
    at: '0x800891c4',
    cleared: [
      { at: `0x${FRAME_STATE_WORD.toString(16)}`, width: 4, before: before.word, after: state.global.read32(FRAME_STATE_WORD) },
      { at: `0x${FRAME_STATE_BYTE.toString(16)}`, width: 1, before: before.byte, after: state.global.read8(FRAME_STATE_BYTE) },
    ],
    changed: before.word !== 0 || before.byte !== 0,
    // The frame dispatcher the fields belong to; both entries are unported (see `unported`).
    dispatch: { at: '0x800891e8', mode: state.global.read8(0x2c) },
    unported: [
      '0x800891e8 / 0x800892a0: the frame dispatcher that branches on global+0x2C into 0x80093334 (+0x2C = 0), 0x800893FC (+0x2C = 1) and 0x8005073C (+0x2C = 3); none of the three is ported, and the boot leaves +0x2C at 0',
    ],
  };
}
