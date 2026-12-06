/**
 * A PowerPC 403 integer core, written to execute Thrill Drive's own code.
 *
 * Scope is set by measurement, not by ambition: the 576 instructions the boot document transcribes
 * from executed PCs use 62 integer mnemonics and no floating point or AltiVec at all, so this core
 * implements the integer 403 subset — D-form load/store, X-form arithmetic and logic, rotate/mask,
 * condition-register operations, and the branches. Anything else throws with its address and word
 * rather than guessing, so a gap shows up as a named gap in the runner's log.
 *
 * Conventions:
 *   - `gpr` holds raw 32-bit values as signed Int32Array entries; every consumer applies `>>> 0`.
 *   - `cr` is the 32-bit condition register in ISA bit order (CR bit 0 = the sign/LT bit of field 0,
 *     held at bit 31 of the word).
 *   - `pc` is always the address of the *next* instruction: `step()` fetches at `pc`, advances four
 *     bytes, then executes, so branches compute `(pc - 4) + displacement` exactly as the ISA does.
 *   - Translation is off, so addresses are physical. The only exception modelled is the external interrupt:
 *     MSR[EE], SRR0/SRR1 and EVPR, with the 0x500 vector and `rfi`. Neither the image nor the board's
 *     handler needs any other exception yet, and an unexpected one should surface as a named gap.
 */

const SPR_LR = 8;
const SPR_CTR = 9;
const SPR_XER = 1;
// SPR numbers are measured, not remembered: `unidasm -arch powerpc` on the image's own accessor
// functions at 0x80001398-0x80001558 names each one, and the field decode below reproduces them
// (tblo=989, tbhi=988, tcr=986, dac1=1014, hid0=1008).
const SPR_TBL = 989;
const SPR_TBU = 988;
const SPR_PVR = 287;
const SPR_SRR0 = 26;
const SPR_SRR1 = 27;
// EVPR is SPR 982 on this part, measured rather than assumed: the reset stub at 0x80000088 computes its own
// address (`bl`/`mfspr lr`/`addi -0x88`) and writes the resulting 0x80000000 to SPR 982 at 0x80000090, which
// is the value MAME reports for EVPR in the main loop (probe217). Nothing writes the 979 the 4xx manuals
// quote, and a run with 979 as EVPR took the vector at 0x00000500 and died there.
const SPR_EVPR = 982;
// DCR numbers are read off the image, not remembered: the handler at 0x80000500 does `mfdcr r31,<0x02>` at
// 0x80000528 and dispatches on bits 4, 26 and 20 of the word, so 0x02 is the external interrupt status
// register; the boot zeroes 0x42 at 0x8000009C, which is the enable register beside it (MAME shows the
// enables as 0x10 in the main loop).
const DCR_EXISR = 0x02;
const DCR_EXIER = 0x42;
const MSR_EE = 0x8000;
const VEC_EXTERNAL = 0x500;

/** Standard SPR field encoding: the high five bits sit in bits 15-11, the low five in bits 20-16. */
function sprOf(w) {
  return (((w >>> 11) & 0x1f) << 5) | ((w >>> 16) & 0x1f);
}

function maskBits(mb, me) {
  let m = 0;
  for (let i = mb; ; i = (i + 1) & 31) {
    m |= 1 << (31 - i);
    if (i === me) break;
  }
  return m >>> 0;
}

function rotl32(v, n) {
  if ((n & 31) === 0) return v >>> 0;
  return ((v << n) | (v >>> (32 - n))) >>> 0;
}

function sext(v, bits) {
  const sh = 32 - bits;
  return (v << sh) >> sh;
}

export class PPC403 {
  constructor(bus) {
    this.bus = bus;
    this.gpr = new Int32Array(32);
    this.pc = 0;
    this.lr = 0;
    this.ctr = 0;
    this.cr = 0;
    this.ca = 0; // XER[CA]
    this.ov = 0; // XER[OV]
    this.msr = 0;
    this.srr0 = 0;
    this.srr1 = 0;
    this.evpr = 0; // exception vector prefix: the 0x500 vector lives at (evpr & 0xffff0000) | 0x500
    this.exisr = 0; // pending external interrupt bits, as the guest's handler reads them
    this.exceptions = 0; // external interrupts taken, so the runner can report the rate
    this.tb = 0; // time base: one tick per step unless the runner sets tbPer
    this.steps = 0;
    this.sprLatch = new Map();
    this.dcr = new Map();
    this.unimplemented = null;
  }

  // ------------------------------------------------------------------ registers

  r(i) { return this.gpr[i] >>> 0; }
  /**
   * r0 is an ordinary register on PowerPC — only the *immediate* forms treat a zero rA as "no base".
   * Treating it as hardwired (the MIPS rule) leaves `li r0,0x10` unexecuted, so a following
   * `mtspr ctr,r0` loads zero and every `bdnz` on it becomes a 2^32-iteration loop. That single
   * mistake is what stalled the boot chain at 0x80046460.
   */
  setR(i, v) {
    this.gpr[i] = v | 0;
  }

  crBit(i) { return (this.cr >>> (31 - i)) & 1; }
  so() { return this.crBit(0); }

  setCrField(n, lt, gt, eq) {
    const v = ((lt ? 1 : 0) << 3) | ((gt ? 1 : 0) << 2) | ((eq ? 1 : 0) << 1) | this.so();
    const sh = 28 - n * 4;
    this.cr = ((this.cr & ~(0xf << sh)) | (v << sh)) >>> 0;
  }

  cmpField(n, a, b, signed) {
    const x = signed ? (a | 0) : a >>> 0;
    const y = signed ? (b | 0) : b >>> 0;
    this.setCrField(n, x < y, x > y, x === y);
  }

  /**
   * Rc (the low bit of an X-form word): record the result in CR0 as a signed compare with zero.
   * The formatter's character loop is `extsb. r3,r6` at 0x80053DC0 followed by `bne`, so a missing
   * CR0 update leaves that branch reading a stale field and the banner never ends.
   */
  rc0(i, rc) {
    if (rc) this.cmpField(0, this.r(i), 0, true);
  }

  sprRead(n) {
    switch (n) {
      case SPR_LR: return this.lr;
      case SPR_CTR: return this.ctr;
      case SPR_XER: return ((this.so() << 31) | (this.ov << 30) | (this.ca << 29)) >>> 0;
      case SPR_TBL: return this.tb >>> 0;
      case SPR_TBU: return Math.floor(this.tb / 0x100000000) >>> 0;
      case SPR_PVR: return 0x00200000; // 403GCX class part number
      case SPR_SRR0: return this.srr0;
      case SPR_SRR1: return this.srr1;
      case SPR_EVPR: return this.evpr;
      default: return this.sprLatch.get(n) || 0;
    }
  }

  /**
   * DCR space (403 device control registers): mfdcr/mtdcr see a small latch, not the devices - except the
   * external interrupt status register, which is what the board's handler actually tests. Its bits are
   * write-1-to-clear, the 4xx convention (the boot writes zero to it at 0x800000A4, which clears nothing).
   */
  dcrRead(n) {
    if (n === DCR_EXISR) return this.exisr >>> 0;
    return this.dcr.get(n) || 0;
  }

  dcrWrite(n, v) {
    if (n === DCR_EXISR) { this.exisr = (this.exisr & ~v) >>> 0; return; }
    this.dcr.set(n, v >>> 0);
  }

  /** The board raises an interrupt line: one bit of EXISR, taken when MSR[EE] and that bit's EXIER enable
   * are both set (the main loop runs with EE = 0x8000 and EXIER = 0x10, measured by probe216/217). */
  raiseExternal(bit) {
    this.exisr = (this.exisr | bit) >>> 0;
  }

  /** The handler's acknowledge: the guest's disable/ack write drops the pending bits it names. */
  ackExternal(bit) {
    this.exisr = (this.exisr & ~bit) >>> 0;
  }

  sprWrite(n, v) {
    switch (n) {
      case SPR_LR: this.lr = v >>> 0; break;
      case SPR_CTR: this.ctr = v >>> 0; break;
      case SPR_XER:
        this.ov = (v >>> 30) & 1;
        this.ca = (v >>> 29) & 1;
        this.setCrField(0, this.crBit(0), this.crBit(1), this.crBit(2)); // SO follows the written bit 0
        this.cr = ((this.cr & 0x7fffffff) | (((v >>> 31) & 1) << 31)) >>> 0;
        break;
      case SPR_SRR0: this.srr0 = v >>> 0; break;
      case SPR_SRR1: this.srr1 = v >>> 0; break;
      case SPR_EVPR: this.evpr = v >>> 0; break;
      default: this.sprLatch.set(n, v >>> 0); break;
    }
  }

  // ------------------------------------------------------------------ fetch and run

  fetch(addr) {
    return this.bus.read32(addr);
  }

  step() {
    // External interrupt, taken at an instruction boundary before the next fetch. This is the whole reason
    // the main loop at 0x800022B4 does anything at all: without it the guest's queue never fills.
    if ((this.msr & MSR_EE) !== 0 && (this.exisr & this.dcrRead(DCR_EXIER)) !== 0) {
      this.srr0 = this.pc >>> 0;
      this.srr1 = this.msr >>> 0;
      this.msr = (this.msr & ~MSR_EE) >>> 0;
      this.pc = ((this.evpr & 0xffff0000) | VEC_EXTERNAL) >>> 0;
      this.steps += 1;
      this.tb += 1;
      this.exceptions += 1;
      return;
    }
    const pc = this.pc >>> 0;
    const w = this.fetch(pc);
    this.pc = (pc + 4) >>> 0;
    this.steps += 1;
    this.tb += 1;
    this.execute(w, pc);
  }

  execute(w, pc) {
    const op = w >>> 26;
    switch (op) {
      case 14: { // addi
        const rt = (w >>> 21) & 31, ra = (w >>> 16) & 31;
        const v = (this.r(ra) + sext(w & 0xffff, 16)) | 0;
        this.setR(rt, ra === 0 ? sext(w & 0xffff, 16) : v);
        return;
      }
      case 15: { // addis — `ra === 0` means the immediate is used, *not* r0's contents (this is `lis`)
        const rt = (w >>> 21) & 31, ra = (w >>> 16) & 31;
        const imm = (w & 0xffff) << 16;
        this.setR(rt, (ra === 0 ? imm : (this.r(ra) + imm)) | 0);
        return;
      }
      case 12: case 13: { // addic / addic.
        const rt = (w >>> 21) & 31, ra = (w >>> 16) & 31;
        const a = this.r(ra), b = sext(w & 0xffff, 16) >>> 0;
        const s = a + b;
        this.setR(rt, s | 0);
        this.ca = s > 0xffffffff ? 1 : 0;
        if (op === 13) this.cmpField(0, this.r(rt), 0, true);
        return;
      }
      case 7: { // mulli
        const rt = (w >>> 21) & 31, ra = (w >>> 16) & 31;
        this.setR(rt, Math.imul(this.r(ra) | 0, sext(w & 0xffff, 16)));
        return;
      }
      case 8: { // subfic
        const rt = (w >>> 21) & 31, ra = (w >>> 16) & 31;
        const a = this.r(ra), b = sext(w & 0xffff, 16) >>> 0;
        this.setR(rt, (b - a) | 0);
        this.ca = b >= a ? 1 : 0;
        return;
      }
      case 10: case 11: { // cmpli / cmpi
        // cmpi's immediate is sign-extended, cmpli's is zero-extended. Passing the raw 16 bits to a
        // signed compare made `cmpwi cr1,r3,-1` compare against 65535, so the streamer's end-of-set
        // test at 0x8007E1E4 never set EQ and the loop ran past the terminator.
        const bf = (w >>> 23) & 7, ra = (w >>> 16) & 31;
        const imm = op === 11 ? (sext(w & 0xffff, 16) >>> 0) : (w & 0xffff);
        this.cmpField(bf, this.r(ra), imm, op === 11);
        return;
      }
      // The five D-form logical ops put the *source* in bits 25-21 and the *destination* in bits
      // 20-16 — the reverse of the arithmetic D-form, where bits 25-21 are rT. Decoding them like
      // `addi` made `ori r17,r3,0xFF00` (0x80053EC0, the console flusher's shift register) write r3
      // instead of r17, so r17 stayed 0, every record decoded as a back-reference and r22 never
      // reached zero. Field order is the ISA's, confirmed against MAME's disassembly of that word.
      case 24: { // ori
        const ra = (w >>> 16) & 31, rs = (w >>> 21) & 31;
        this.setR(ra, this.r(rs) | (w & 0xffff));
        return;
      }
      case 25: { // oris
        const ra = (w >>> 16) & 31, rs = (w >>> 21) & 31;
        this.setR(ra, this.r(rs) | ((w & 0xffff) << 16));
        return;
      }
      case 26: { // xori
        const ra = (w >>> 16) & 31, rs = (w >>> 21) & 31;
        this.setR(ra, this.r(rs) ^ (w & 0xffff));
        return;
      }
      case 27: { // xoris
        const ra = (w >>> 16) & 31, rs = (w >>> 21) & 31;
        this.setR(ra, this.r(rs) ^ ((w & 0xffff) << 16));
        return;
      }
      case 28: { // andi.
        const ra = (w >>> 16) & 31, rs = (w >>> 21) & 31;
        this.setR(ra, this.r(rs) & (w & 0xffff));
        this.cmpField(0, this.r(ra), 0, true);
        return;
      }
      case 29: { // andis.
        const ra = (w >>> 16) & 31, rs = (w >>> 21) & 31;
        this.setR(ra, this.r(rs) & ((w & 0xffff) << 16));
        this.cmpField(0, this.r(ra), 0, true);
        return;
      }
      case 18: return this.branch(w, pc);
      case 16: return this.branchConditional(w, pc);
      case 19: return this.op19(w, pc);
      case 17: throw this.fail(w, pc, 'sc');
      case 20: case 21: case 23: return this.rotate(w, op);
      case 31: return this.op31(w, pc);
      case 32: return this.loadInt(w, 4, false, false);
      case 33: return this.loadInt(w, 4, true, false);
      case 34: return this.loadInt(w, 1, false, false);
      case 35: return this.loadInt(w, 1, true, false);
      case 40: return this.loadInt(w, 2, false, false);
      case 41: return this.loadInt(w, 2, true, false);
      case 42: return this.loadInt(w, 2, false, true);
      case 43: return this.loadInt(w, 2, true, true);
      case 36: return this.storeInt(w, 4, false);
      case 37: return this.storeInt(w, 4, true);
      case 38: return this.storeInt(w, 1, false);
      case 39: return this.storeInt(w, 1, true);
      case 44: return this.storeInt(w, 2, false);
      case 45: return this.storeInt(w, 2, true);
      case 46: { // lmw
        const rt = (w >>> 21) & 31, ra = (w >>> 16) & 31;
        // D-form: EA = (RA|0) + EXTS(D), the same displacement every other D-form load uses.
        // Ignoring it made `lmw r27,-0x14(r1)` read from r1 and so restore r29 from the caller's
        // LR slot; that is the 0x80002624 the boot passed to the pattern filler as a count.
        let addr = (((ra === 0 ? 0 : this.r(ra)) + sext(w & 0xffff, 16))) >>> 0;
        for (let i = rt === 0 ? 1 : rt; i < 32; i++) {
          this.setR(i, this.bus.read32(addr));
          addr = (addr + 4) >>> 0;
        }
        return;
      }
      case 47: { // stmw
        const rs = (w >>> 21) & 31, ra = (w >>> 16) & 31;
        let addr = (((ra === 0 ? 0 : this.r(ra)) + sext(w & 0xffff, 16))) >>> 0;
        for (let i = rs === 0 ? 1 : rs; i < 32; i++) {
          this.bus.write32(addr, this.r(i));
          addr = (addr + 4) >>> 0;
        }
        return;
      }
      default:
        throw this.fail(w, pc, `primary opcode ${op}`);
    }
  }

  fail(w, pc, what) {
    const e = new Error(`unimplemented ${what} at 0x${pc.toString(16).padStart(8, '0')} (0x${(w >>> 0).toString(16).padStart(8, '0')})`);
    this.unimplemented = { pc, w: w >>> 0, what };
    return e;
  }

  // ------------------------------------------------------------------ load / store

  loadInt(w, size, update, signed) {
    const rt = (w >>> 21) & 31, ra = (w >>> 16) & 31;
    const base = ra === 0 ? 0 : this.r(ra);
    const addr = (base + sext(w & 0xffff, 16)) >>> 0;
    let v;
    if (size === 4) v = this.bus.read32(addr);
    else if (size === 2) v = signed ? sext(this.bus.read16(addr), 16) : this.bus.read16(addr);
    else v = this.bus.read8(addr);
    this.setR(rt, v);
    if (update) this.setR(ra, addr);
  }

  storeInt(w, size, update) {
    const rs = (w >>> 21) & 31, ra = (w >>> 16) & 31;
    const base = ra === 0 ? 0 : this.r(ra);
    const addr = (base + sext(w & 0xffff, 16)) >>> 0;
    const v = this.r(rs);
    if (size === 4) this.bus.write32(addr, v);
    else if (size === 2) this.bus.write16(addr, v);
    else this.bus.write8(addr, v);
    if (update) this.setR(ra, addr);
  }

  // ------------------------------------------------------------------ rotate / mask

  rotate(w, op) {
    const ra = (w >>> 16) & 31, rs = (w >>> 21) & 31;
    const sh = (w >>> 11) & 31;
    const mb = (w >>> 6) & 31, me = (w >>> 1) & 31;
    const rc = w & 1;
    let v;
    if (op === 23) {
      const n = this.r((w >>> 11) & 31) & 31; // rlwnm rotates by register
      v = rotl32(this.r(rs), n) & maskBits(mb, me);
    } else if (op === 20) {
      const m = maskBits(mb, me);
      v = (rotl32(this.r(rs), sh) & m) | (this.r(ra) & ~m);
    } else {
      v = rotl32(this.r(rs), sh) & maskBits(mb, me);
    }
    this.setR(ra, v);
    if (rc) this.cmpField(0, this.r(ra), 0, true);
  }

  // ------------------------------------------------------------------ branches

  branch(w, pc) {
    const lk = w & 1;
    if (lk) this.lr = this.pc >>> 0;
    const li = sext(w & 0x03fffffc, 26);
    const target = (w & 2) ? (li >>> 0) : ((pc + li) >>> 0);
    this.pc = target;
  }

  /**
   * BO decode, taken from the encodings MAME's disassembler prints rather than from memory:
   * `bdnz` is BO 16 and `bdz` is BO 18, so 0x02 selects the inverted counter test, and the 0x10 that
   * both carry means "do not test CR" (bt 12 / bf 4 carry 0x08 for the wanted CR value).
   */
  conditionOk(bo, bi) {
    let ctrOk = true;
    if ((bo & 0x04) === 0) {
      this.ctr = (this.ctr - 1) >>> 0;
      ctrOk = (bo & 0x02) ? this.ctr === 0 : this.ctr !== 0;
    }
    const condOk = (bo & 0x10) ? true : this.crBit(bi) === ((bo & 0x08) ? 1 : 0);
    return ctrOk && condOk;
  }

  branchConditional(w, pc) {
    const bo = (w >>> 21) & 0x1f, bi = (w >>> 16) & 0x1f;
    if (!this.conditionOk(bo, bi)) return;
    if (w & 1) this.lr = this.pc >>> 0;
    const bd = sext(w & 0xfffc, 16);
    this.pc = (w & 2) ? (bd >>> 0) : ((pc + bd) >>> 0);
  }

  op19(w, pc) {
    const xo = (w >>> 1) & 0x3ff;
    const bo = (w >>> 21) & 0x1f, bi = (w >>> 16) & 0x1f;
    switch (xo) {
      case 16: { // bclr (blr is BO 20: no CTR test, no CR test)
        if (!this.conditionOk(bo, bi)) return;
        const target = this.lr >>> 0;
        if (w & 1) this.lr = this.pc >>> 0;
        this.pc = target;
        return;
      }
      case 528: { // bcctr
        if (!this.conditionOk(bo, bi)) return;
        const target = this.ctr >>> 0;
        if (w & 1) this.lr = this.pc >>> 0;
        this.pc = target;
        return;
      }
      case 0: { // mcrf
        const crd = (w >>> 23) & 7, crs = (w >>> 18) & 7;
        const sh = 28 - crs * 4;
        const f = (this.cr >>> sh) & 0xf;
        const dsh = 28 - crd * 4;
        this.cr = ((this.cr & ~(0xf << dsh)) | (f << dsh)) >>> 0;
        return;
      }
      case 33: case 129: case 193: case 225: case 257: case 289: case 417: case 449: {
        // CR-logical operands are bt (25-21), ba (20-16) and bb (15-11); the engine used to read bt
        // as the first operand, which quietly turned `crand bt,ba,bb` into `crand bt,bt,bt`.
        const a = this.crBit((w >>> 16) & 31), b = this.crBit((w >>> 11) & 31);
        let v;
        switch (xo) {
          case 33: v = (a | b) ^ 1; break;   // crnor
          case 129: v = a & (b ^ 1); break;  // crandc
          case 193: v = a ^ b; break;        // crxor
          case 225: v = (a & b) ^ 1; break;  // crnand
          case 257: v = a & b; break;        // crand
          case 289: v = a === b ? 1 : 0; break; // creqv
          case 417: v = (a ^ 1) & b; break;  // crorc
          default: v = a | b; break;         // cror
        }
        const bt = (w >>> 21) & 31;
        const sh = 31 - bt;
        this.cr = ((this.cr & ~(1 << sh)) | (v << sh)) >>> 0;
        return;
      }
      // isync: a pipeline flush with no architectural effect on this core. The 2D init issues it
      // between the board-program tables and the upload (0x80001158, 0x4C00012C), and stopping there
      // would have been an artefact of the core rather than of the machine.
      case 150: return;
      // rfi returns from the external interrupt by restoring the interrupted PC and MSR; rfci (0x80000500
      // does not use it) still has no model, so it stays a named gap.
      case 50: this.msr = this.srr1 >>> 0; this.pc = this.srr0 >>> 0; return;
      case 51: throw this.fail(w, pc, 'rfci');
      default: throw this.fail(w, pc, `opcode 19 xo ${xo}`);
    }
  }

  // ------------------------------------------------------------------ X-form

  op31(w, pc) {
    const xo = (w >>> 1) & 0x3ff;
    // rt is bits 25-21 and ra is bits 20-16. Arithmetic X-forms read that as rD/rA, but the
    // logic, shift and extend X-forms read it as rS/rA, so those cases use `rt` as a *source*.
    const rt = (w >>> 21) & 31, ra = (w >>> 16) & 31, rb = (w >>> 11) & 31;
    const a = this.r(ra), b = this.r(rb);
    const rc = w & 1;
    switch (xo) {
      case 0: this.cmpField((w >>> 23) & 7, a, b, true); return;   // cmp
      case 32: this.cmpField((w >>> 23) & 7, a, b, false); return; // cmpl
      case 266: { const v = (a + b) | 0; this.setR(rt, v); this.rc0(rt, rc); return; } // add
      case 40: { const v = (b - a) | 0; this.setR(rt, v); this.rc0(rt, rc); return; }  // subf
      case 10: { const s = a + b; this.setR(rt, s | 0); this.ca = s > 0xffffffff ? 1 : 0; this.rc0(rt, rc); return; } // addc
      case 8: { // subfc: ~a + b + 1
        const s = (~a >>> 0) + b + 1;
        this.setR(rt, s | 0);
        this.ca = s > 0xffffffff ? 1 : 0;
        this.rc0(rt, rc);
        return;
      }
      case 138: { const s = a + b + this.ca; this.setR(rt, s | 0); this.ca = s > 0xffffffff ? 1 : 0; this.rc0(rt, rc); return; } // adde
      case 136: { // subfe
        const s = (~a >>> 0) + b + this.ca;
        this.setR(rt, s | 0);
        this.ca = s > 0xffffffff ? 1 : 0;
        this.rc0(rt, rc);
        return;
      }
      case 104: { const v = (-a) | 0; this.setR(rt, v); this.rc0(rt, rc); return; } // neg
      case 75: { // mulhw (signed)
        const p = BigInt(a | 0) * BigInt(b | 0);
        this.setR(rt, Number(BigInt.asIntN(32, p >> 32n)));
        this.rc0(rt, rc);
        return;
      }
      case 11: { // mulhwu (unsigned)
        const p = BigInt(a >>> 0) * BigInt(b >>> 0);
        this.setR(rt, Number(BigInt.asUintN(32, p >> 32n)));
        this.rc0(rt, rc);
        return;
      }
      case 235: { const v = Math.imul(a | 0, b | 0); this.setR(rt, v); this.rc0(rt, rc); return; } // mullw
      case 19: this.setR(rt, this.cr); return; // mfcr
      case 144: { // mtcrf
        const crm = (w >>> 12) & 0xff;
        const s = this.r(rt);
        for (let i = 0; i < 8; i++) {
          if (!(crm & (0x80 >>> i))) continue;
          const sh = 28 - i * 4;
          this.cr = ((this.cr & ~(0xf << sh)) | (((s >>> sh) & 0xf) << sh)) >>> 0;
        }
        return;
      }
      // X-form logic, shifts and extends put the *first source* in bits 25-21 (where the
      // arithmetic X-forms put rD) and the destination in bits 20-16 — the same split that bites
      // the D-form logicals above. Reading the source out of rA made `extsb. r3,r6` extend r3
      // instead of r6, which is the formatter's character loop at 0x80053DC0.
      case 28: { const v = this.r(rt) & b; this.setR(ra, v); this.rc0(ra, rc); return; }   // and
      case 60: { const v = this.r(rt) & ~b; this.setR(ra, v); this.rc0(ra, rc); return; }  // andc
      case 444: { const v = this.r(rt) | b; this.setR(ra, v); this.rc0(ra, rc); return; }  // or
      case 412: { const v = this.r(rt) | ~b; this.setR(ra, v); this.rc0(ra, rc); return; } // orc
      case 316: { const v = this.r(rt) ^ b; this.setR(ra, v); this.rc0(ra, rc); return; }  // xor
      case 124: { const v = ~(this.r(rt) | b); this.setR(ra, v); this.rc0(ra, rc); return; }  // nor
      case 476: { const v = ~(this.r(rt) & b); this.setR(ra, v); this.rc0(ra, rc); return; }  // nand
      case 284: { const v = ~(this.r(rt) ^ b); this.setR(ra, v); this.rc0(ra, rc); return; }  // eqv
      case 24: { const v = (b & 0x3f) > 31 ? 0 : (this.r(rt) << b) >>> 0; this.setR(ra, v); this.rc0(ra, rc); return; } // slw
      case 536: { const v = (b & 0x3f) > 31 ? 0 : (this.r(rt) >>> b) >>> 0; this.setR(ra, v); this.rc0(ra, rc); return; } // srw
      case 792: { // sraw
        const n = b & 0x3f, s = this.r(rt);
        if (n > 31) { this.setR(ra, s >> 31); this.ca = (s | 0) < 0 ? 1 : 0; }
        else { this.setR(ra, (s | 0) >> n); this.ca = n ? (((s >>> (n - 1)) & 1) ? 1 : 0) : 0; }
        this.rc0(ra, rc);
        return;
      }
      case 824: { // srawi
        const n = rb, s = this.r(rt);
        this.setR(ra, (s | 0) >> n);
        this.ca = n ? ((s >>> (n - 1)) & 1) : 0;
        this.rc0(ra, rc);
        return;
      }
      case 26: { const v = Math.clz32(this.r(rt)); this.setR(ra, v); this.rc0(ra, rc); return; } // cntlzw
      case 922: { const v = sext(this.r(rt) & 0xffff, 16); this.setR(ra, v); this.rc0(ra, rc); return; } // extsh
      case 954: { const v = sext(this.r(rt) & 0xff, 8); this.setR(ra, v); this.rc0(ra, rc); return; }    // extsb
      case 339: this.setR(rt, this.sprRead(sprOf(w))); return; // mfspr
      case 467: this.sprWrite(sprOf(w), this.r(rt)); return;     // mtspr
      case 371: this.setR(rt, this.tb >>> 0); return; // mftb
      case 323: this.setR(rt, this.dcrRead((w >>> 11) & 0x3ff)); return; // mfdcr
      case 451: this.dcrWrite((w >>> 11) & 0x3ff, this.r(rt)); return;   // mtdcr
      case 210: case 242: return; // mtsr / mtsrin: no translation in this model
      case 119: { // lbzux
        const addr = (a + b) >>> 0;
        this.setR(rt, this.bus.read8(addr));
        this.setR(ra, addr);
        return;
      }
      case 131: this.msr = (this.msr | (this.r(rt) & 0x8000)) >>> 0; return; // wrtee
      case 163: this.msr = (this.msr | 0x8000) >>> 0; return;               // wrteei
      case 83: this.setR(rt, this.msr); return;       // mfmsr
      case 146: this.msr = this.r(rt); return;        // mtmsr
      case 23: { // lwzx
        this.setR(rt, this.bus.read32((a + b) >>> 0));
        return;
      }
      case 55: { // lwzux
        const addr = (a + b) >>> 0;
        this.setR(rt, this.bus.read32(addr));
        this.setR(ra, addr);
        return;
      }
      case 87: this.setR(rt, this.bus.read8((a + b) >>> 0)); return; // lbzx
      case 279: this.setR(rt, this.bus.read16((a + b) >>> 0)); return; // lhzx
      case 311: { const addr = (a + b) >>> 0; this.setR(rt, this.bus.read16(addr)); this.setR(ra, addr); return; }
      case 343: this.setR(rt, sext(this.bus.read16((a + b) >>> 0), 16)); return; // lhax
      case 151: this.bus.write32((a + b) >>> 0, this.r(rt)); return; // stwx
      case 183: { const addr = (a + b) >>> 0; this.bus.write32(addr, this.r(rt)); this.setR(ra, addr); return; }
      case 215: this.bus.write8((a + b) >>> 0, this.r(rt)); return;  // stbx
      case 407: this.bus.write16((a + b) >>> 0, this.r(rt)); return; // sthx
      case 439: { const addr = (a + b) >>> 0; this.bus.write16(addr, this.r(rt)); this.setR(ra, addr); return; } // sthux
      case 247: { const addr = (a + b) >>> 0; this.bus.write8(addr, this.r(rt)); this.setR(ra, addr); return; }  // stbux
      case 20: this.setR(rt, this.bus.read32((a + b) >>> 0)); return; // lwarx (no reservation model)
      case 150: { // stwcx.
        this.bus.write32((a + b) >>> 0, this.r(rt));
        this.cr = (this.cr | 2) >>> 0; // EQ = 1: store succeeded
        this.cmpField(0, 0, 0, true);
        this.cr = ((this.cr & ~0x2) | 0x2) >>> 0;
        return;
      }
      case 54: case 86: case 246: case 262: case 278: case 306: case 370: case 470:
      case 566: case 758: case 966: case 978: case 998: case 1010: case 854: case 598:
        return; // cache and TLB maintenance: this model has no caches and no translation
      case 459: { // divwu
        if (b === 0) { this.setR(rt, 0); return; }
        this.setR(rt, Math.floor((a >>> 0) / (b >>> 0)) >>> 0);
        this.rc0(rt, rc);
        return;
      }
      case 491: { // divw
        const d = b | 0;
        if (d === 0) { this.setR(rt, 0); return; }
        if ((a | 0) === -0x80000000 && d === -1) { this.setR(rt, -0x80000000); return; }
        this.setR(rt, (((a | 0) / d) | 0));
        this.rc0(rt, rc);
        return;
      }
      case 200: { const s = (~a >>> 0) + this.ca; this.setR(rt, s | 0); this.ca = s > 0xffffffff ? 1 : 0; this.rc0(rt, rc); return; } // subfze
      case 202: { const s = a + this.ca; this.setR(rt, s | 0); this.ca = s > 0xffffffff ? 1 : 0; this.rc0(rt, rc); return; }             // addze
      case 232: { const s = (~a >>> 0) - 1 + this.ca; this.setR(rt, s | 0); this.ca = s > 0xffffffff ? 1 : 0; this.rc0(rt, rc); return; } // subfme
      case 234: { const s = a - 1 + this.ca; this.setR(rt, s | 0); this.ca = s > 0xffffffff ? 1 : 0; this.rc0(rt, rc); return; }          // addme
      case 512: { // mcrxr: field <- XER[SO,OV,0,0], then OV and CA clear
        const f = (w >>> 23) & 7;
        const v = ((this.so() << 3) | (this.ov << 2)) >>> 0;
        const sh = 28 - f * 4;
        this.cr = ((this.cr & ~(0xf << sh)) | (v << sh)) >>> 0;
        this.ov = 0;
        this.ca = 0;
        return;
      }
      case 1014: { // dcbz
        const addr = (a + b) & ~31;
        for (let i = 0; i < 32; i++) this.bus.write8((addr + i) >>> 0, 0);
        return;
      }
      case 534: { // lwbrx
        const v = this.bus.read32((a + b) >>> 0);
        this.setR(rt, (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) >>> 0);
        return;
      }
      case 662: { // stwbrx
        const v = this.r(rt);
        this.bus.write32((a + b) >>> 0, (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) >>> 0);
        return;
      }
      default:
        throw this.fail(w, pc, `opcode 31 xo ${xo}`);
    }
  }
}

export { maskBits, rotl32, sext };
