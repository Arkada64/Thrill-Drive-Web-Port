/**
 * The CG board's PowerPC-facing window: 64 KB of banked shared RAM at 0x78000000-0x7800FFFF and
 * the 4-byte comm register at 0x780C0000-0x780C0003.
 *
 * Everything here is transcribed from `konppc.cpp` (`konppc_device`), not inferred:
 *
 *   static constexpr unsigned DSP_BANK_SIZE      = 0x10000;
 *   static constexpr unsigned DSP_BANK_SIZE_WORD = (DSP_BANK_SIZE / 4);        // 0x4000
 *   m_dsp_shared_ram[i] = std::make_unique<uint32_t[]>(DSP_BANK_SIZE * 2/4);   // 0x8000 words
 *   m_dsp_shared_ram_bank[i] = 0;
 *   m_dsp_state[i] = 0x80;
 *
 * So shared RAM is two 0x4000-word banks (128 KB in all) and the window shows one bank at a time.
 *
 * Access width is part of the contract, which is why this module takes a `mem_mask` instead of
 * only a byte: `cgboard_dsp_comm_w_ppc` is a 32-bit handler that inspects `ACCESSING_BITS_24_31`,
 * `ACCESSING_BITS_16_23` and `ACCESSING_BITS_0_7` separately. The same register therefore does
 * different things depending on how the CPU touched it - a byte write to 0x780C0000 drives bits
 * 24-31, a byte write to 0x780C0001 drives bits 16-23, and only the first can select the shared
 * bank or release the DSP. Collapsing the register to "a byte" would lose that.
 *
 * Evidence about the boot's own traffic (`probe20`/`probe21`/`probe28`): exactly 7 comm writes,
 * all at offset 0, then silence - and `probe28` printed their values masked to 8 bits (0,1,0,1,1,
 * 3,3), which cannot distinguish a byte write of 1 from a word write of 0x01000000. Bits 24-31
 * are exactly where the bank and reset bits live, so that print says nothing about either. The
 * handler below is width-faithful so the question stays answerable once a probe prints full data.
 */

/** Shared RAM window, as `hornet_map` maps it: `map(0x78000000, 0x7800ffff).rw(...)`. */
export const CG_SHARED = Object.freeze({ base: 0x78000000, end: 0x7800ffff, size: 0x10000 });

/** Comm register: `map(0x780c0000, 0x780c0003).rw(...)`, one 32-bit register. */
export const CG_COMM = Object.freeze({ base: 0x780c0000, end: 0x780c0003, size: 4 });

/** `DSP_BANK_SIZE_WORD`: words in one bank. */
export const SHARED_BANK_WORDS = 0x4000;

/** Two banks: `DSP_BANK_SIZE * 2 / 4`. */
export const SHARED_WORDS = 0x8000;

/** `m_dsp_state[i] = 0x80` at device_start; bits 16-23 of a comm read. */
export const DSP_STATE_INITIAL = 0x80;

/** What `if (BIT(data, 31)) m_dsp_state |= 0x10;` adds. */
export const DSP_STATE_READY = 0x10;

/**
 * The comm bits, named so the code below reads like the C++ it came from.
 *
 *   31  m_dsp_state |= 0x10
 *   29  k033906->set_reg(BIT(data, 29))          PCI bridge register
 *   28  BIT(data, 28) ? reset CLEAR : reset ASSERT
 *   26  BIT(data, 26) -> DSP IRQ1 assert
 *   25  BIT(data, 25) -> DSP IRQ0 assert
 *   24  m_dsp_shared_ram_bank = BIT(data, 24)
 *   22  m_enable_3d = BIT(data, 22)              (inside ACCESSING_BITS_16_23)
 */
export const COMM_BIT = Object.freeze({
  stateSet: 31,
  pciReg: 29,
  dspReset: 28,
  irq1: 26,
  irq0: 25,
  bank: 24,
  enable3d: 22,
});

/** Big-endian lane masks, as the PowerPC's `mem_mask` reports them. */
export const LANE_MASK = Object.freeze([0xff000000, 0x00ff0000, 0x0000ff00, 0x000000ff]);
export const HALF_MASK = Object.freeze([0xffff0000, 0x0000ffff]);
export const WORD_MASK = 0xffffffff;

const bitSet = (word, index) => ((word >>> index) & 1) === 1;

/**
 * Place a 16-bit value in the upper or lower half of a big-endian 32-bit word.
 *
 * Multiplication rather than `value << 16`, because JavaScript's shifts are signed 32-bit: for
 * `0xdead` the shift gives a negative number, and masking it afterwards keeps the wrong bits.
 * `0xdead * 0x10000` is `0xdead0000` once `>>> 0` makes it unsigned, which is what the bus sends.
 */
function placeHalf(value, halfOffset) {
  const v = value & 0xffff;
  return halfOffset === 0 ? (v * 0x10000) >>> 0 : v;
}

/**
 * One CG board. The port has one (`m_num_cgboards` is 1 for this set: `hornet_lan` with a single
 * `dsp1`), so the board index is not modelled.
 */
export class CgBoard {
  /** 0x8000 32-bit words: `m_dsp_shared_ram`, two banks back to back. */
  words = new Uint32Array(SHARED_WORDS);

  /** `m_dsp_shared_ram_bank`: which bank the PowerPC sees. */
  bank = 0;

  /** `m_dsp_state`: starts 0x80, gets 0x10 OR-ed in by bit 31. Read in bits 16-23. */
  state = DSP_STATE_INITIAL;

  /** `m_dsp_comm_ppc` / `m_dsp_comm_sharc`: two bytes each, per direction. */
  commPpc = [0, 0];
  commSharc = [0, 0];

  /** `m_enable_3d`, set from bit 22. */
  enable3d = false;

  /** The DSP reset line. `konppc` asserts it on reset, so it starts asserted. */
  dspReset = true;

  /**
   * DSP IRQ0/IRQ1 are assert-only here: `cgboard_dsp_comm_w_ppc` never clears them, it only calls
   * `set_input_line(..., ASSERT_LINE)` when the bit is set. That is konppc's behaviour and is kept
   * rather than "fixed", so the port cannot silently disagree with MAME about interrupt state.
   */
  irq0 = false;
  irq1 = false;

  /** `m_k033906->set_reg(BIT(data, 29))`: recorded, nothing reads it yet. */
  pciReg = 0;

  /** `ZR107`/`GTICLUB` only; `HORNET` sets a texture bank from bit 3 of a DSP write. */
  textureBank = 0;

  /** Access counters, so probes and tests can see that traffic happened. */
  stats = { sharedReads: 0, sharedWrites: 0, commReads: 0, commWrites: 0 };

  // --- shared RAM, PowerPC side -----------------------------------------------------------
  //
  //   m_dsp_shared_ram[m_cgboard_id][offset + (bank * DSP_BANK_SIZE_WORD)]
  //
  // `offset` is a word index: the window is 0x4000 words wide.

  wordIndex(offset) {
    return (offset >>> 2) + this.bank * SHARED_BANK_WORDS;
  }

  readShared32(offset) {
    this.stats.sharedReads += 1;
    return this.words[this.wordIndex(offset)] >>> 0;
  }

  /**
   * `COMBINE_DATA(m_dsp_shared_ram[..] + offset)`: merge the lanes the access covers and leave
   * the rest of the word alone, exactly as the macro does.
   */
  writeShared32(offset, data, memMask = WORD_MASK) {
    const index = this.wordIndex(offset);
    this.words[index] = ((this.words[index] & ~memMask) | (data & memMask)) >>> 0;
    this.stats.sharedWrites += 1;
  }

  readShared8(offset) {
    const word = this.readShared32(offset & ~3);
    return (word >>> (8 * (3 - (offset & 3)))) & 0xff;
  }

  writeShared8(offset, value) {
    const lane = offset & 3;
    this.writeShared32(offset & ~3, (value & 0xff) << (8 * (3 - lane)), LANE_MASK[lane]);
  }

  readShared16(offset) {
    const word = this.readShared32(offset & ~3);
    return (word >>> (16 - (offset & 2) * 8)) & 0xffff;
  }

  writeShared16(offset, value) {
    const half = (offset & 2) >>> 1;
    this.writeShared32(offset & ~3, placeHalf(value, offset & 2), HALF_MASK[half]);
  }

  // --- shared RAM, SHARC side -------------------------------------------------------------
  //
  //   if BIT(offset, 0) return  (ram[(offset >> 1) + ((bank ^ 1) * WORDS)] >> 0) & 0xffff;
  //   else              return  (ram[(offset >> 1) + ((bank ^ 1) * WORDS)] >> 16) & 0xffff;
  //
  // Note the `bank ^ 1`: the DSP always sees the bank the PowerPC is not looking at. That is not
  // a transcription slip, it is the double-buffering the driver implements, so it is kept.

  dspWordIndex(offsetHalf) {
    return (offsetHalf >>> 1) + ((this.bank ^ 1) * SHARED_BANK_WORDS);
  }

  readSharedFromDsp(offsetHalf) {
    this.stats.sharedReads += 1;
    const word = this.words[this.dspWordIndex(offsetHalf)] >>> 0;
    return (offsetHalf & 1) === 1 ? word & 0xffff : (word >>> 16) & 0xffff;
  }

  writeSharedFromDsp(offsetHalf, value) {
    const index = this.dspWordIndex(offsetHalf);
    const word = this.words[index];
    const masked = value & 0xffff;
    this.words[index] = (offsetHalf & 1) === 1
      ? ((word & 0xffff0000) | masked) >>> 0
      : ((word & 0x0000ffff) | (masked << 16)) >>> 0;
    this.stats.sharedWrites += 1;
  }

  // --- comm register, PowerPC side --------------------------------------------------------

  /**
   *   return m_dsp_comm_sharc[m_cgboard_id][offset] | (m_dsp_state[m_cgboard_id] << 16);
   *
   * The status byte therefore lands in bits 16-23, i.e. byte lane 1 of the big-endian word.
   */
  readComm32() {
    this.stats.commReads += 1;
    return (this.commSharc[0] | (this.state << 16)) >>> 0;
  }

  readComm8(offset) {
    const word = this.readComm32();
    return (word >>> (8 * (3 - (offset & 3)))) & 0xff;
  }

  readComm16(offset) {
    const word = this.readComm32();
    return (word >>> (16 - (offset & 2) * 8)) & 0xffff;
  }

  /**
   * `cgboard_dsp_comm_w_ppc`, branch for branch:
   *
   *   if (ACCESSING_BITS_24_31) {
   *       bank = BIT(data, 24);
   *       if (BIT(data, 31)) state |= 0x10;
   *       k033906->set_reg(BIT(data, 29));
   *       if (BIT(data, 28)) reset CLEAR; else reset ASSERT;
   *       if (BIT(data, 25)) IRQ0 assert;
   *       if (BIT(data, 26)) IRQ1 assert;
   *   }
   *   if (ACCESSING_BITS_16_23) enable_3d = BIT(data, 22);
   *   if (ACCESSING_BITS_0_7)    comm_ppc[0] = data & 0xff;
   */
  writeComm32(data, memMask = WORD_MASK) {
    const value = data >>> 0;
    this.stats.commWrites += 1;

    if ((memMask & 0xff000000) !== 0) {
      this.bank = bitSet(value, COMM_BIT.bank) ? 1 : 0;
      if (bitSet(value, COMM_BIT.stateSet)) this.state |= DSP_STATE_READY;
      this.pciReg = bitSet(value, COMM_BIT.pciReg) ? 1 : 0;
      this.dspReset = !bitSet(value, COMM_BIT.dspReset);
      if (bitSet(value, COMM_BIT.irq0)) this.irq0 = true;
      if (bitSet(value, COMM_BIT.irq1)) this.irq1 = true;
    }

    if ((memMask & 0x00ff0000) !== 0) {
      this.enable3d = bitSet(value, COMM_BIT.enable3d);
    }

    if ((memMask & 0x000000ff) !== 0) {
      this.commPpc[0] = value & 0xff;
    }
  }

  writeComm8(offset, value) {
    const lane = offset & 3;
    this.writeComm32((value & 0xff) << (8 * (3 - lane)), LANE_MASK[lane]);
  }

  writeComm16(offset, value) {
    const half = (offset & 2) >>> 1;
    this.writeComm32(placeHalf(value, offset & 2), HALF_MASK[half]);
  }

  // --- comm register, SHARC side ----------------------------------------------------------
  //
  //   uint32_t dsp_comm_sharc_r(int board, int offset) { return m_dsp_comm_ppc[board][offset]; }
  //   void dsp_comm_sharc_w(int board, int offset, uint32_t data) {
  //       case CGBOARD_TYPE_HORNET: if (offset == 1) texture_bank->set_entry(BIT(data, 3));
  //       m_dsp_comm_sharc[board][offset] = data;
  //   }
  //
  // Which index each side uses is not settled from the source available here: the PowerPC window
  // is one dword, so `cgboard_dsp_comm_r_ppc` always passes offset 0, while the DSP side passes
  // whatever the SHARC's own address decode produces. Both arrays are kept, indexed as written,
  // and the status the PowerPC actually tests is the `state` byte above.

  readCommFromDsp(offset) {
    return this.commPpc[offset & 1] & 0xff;
  }

  writeCommFromDsp(offset, data) {
    if ((offset & 1) === 1) this.textureBank = (data >>> 3) & 1;
    this.commSharc[offset & 1] = data & 0xff;
  }
}
