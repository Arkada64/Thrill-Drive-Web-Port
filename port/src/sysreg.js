/**
 * PowerPC-side memory map for the port: system registers, CG comm, and the K001604's
 * register file, palette, tile RAM and char RAM.
 *
 * These are stubs, not emulation. Each stands in for hardware the game writes to and never
 * listens back from, or for a line the software only requires to read one value. The
 * disassembly, the live taps and the stub table are in `tools/ghidra/boot-handshake.md`
 * (sections 2-6); the 2D chip's per-offset map is `tools/ghidra/k001604-map.md`. Every
 * comment below points at the evidence for that behaviour.
 *
 * The 0x7D0 block has four windows: sysreg reads 0x7D000000-0x7D00FFFF, sysreg writes
 * 0x7D010000-0x7D01FFFF, the M48T58Y Timekeeper NVRAM at 0x7D020000-0x7D021FFF, and the
 * K056800 sound port at 0x7D030000-0x7D03000F. Above those the GN676 LAN board answers
 * 0x7D040000-0x7D04FFFF (LANC1) and 0x7D050000-0x7D05FFFF (LANC2), which is `lan-board.js` - the
 * boot's init call at 0x80002268 reaches it through offset 4 bit 6 (COMRES) and the two windows.
 *
 * 2D space coverage: registers 0x74000000-0x740000FF, palette 0x74010000-0x7401FFFF, tile
 * 0x74020000-0x7403FFFF, char 0x74040000-0x7407FFFF. The one hole is
 * 0x74000100-0x7400FFFF, and it is a decision rather than an oversight: the board does not
 * decode it either (MAME's `m_cg_view` has entries only for those four ranges), so an
 * access there fails loudly instead of landing in invented memory.
 *
 * Deliberately not here:
 *  - `0x40000000-0x4000000F`, the PowerPC 403GA's own serial port - the JVS link. It sits inside
 *    the CPU, so `hornet_map` has no entry for it (`ppccom.cpp`'s `internal_ppc4xx` maps it to
 *    `ppc4xx_spu_r/w`), and the game never touches it: 0 accesses in 7,200 frames
 *    (`boot-handshake.md` §15 for what the driver there is, §16 for the measurement). Left
 *    unmapped on purpose, so an access fails loudly instead of landing in a model nothing calls.
 *  - `udelay(us)` itself: it is `timing.js`, because the boot's poll and the sound-control pulses
 *    both need it and neither module can own it. The watchdog byte it feeds is still written
 *    through this block (offset 6), and the stub drops it here with the rest.
 *
 * The CG board used to be a stub here and no longer is. `0x78000000-0x7800FFFF` (banked shared
 * RAM) and `0x780C0000-0x780C0003` (the comm register) are modelled in `cgboard.js`, transcribed
 * from `konppc.cpp`: two 0x4000-word banks, the DSP reset line, the 3D enable, the two DSP IRQs,
 * and the status byte the PowerPC reads back in bits 16-23. That window is not decorative - the
 * SHARC boots itself out of the shared RAM through it (`boot-handshake.md` §12), so the port has
 * to get its semantics right before it can run the CG side at all.
 */

import { Adc12138, adcStatusByte } from './adc12138.js';
import { LANC1, LANC2, LanBoard } from './lan-board.js';
import { K001604RegFile, K001604_REGS } from './k001604.js';
import { CHAR_BANK_REG, K001604Ram, K001604_RAM, PaletteRam, PALETTE_RAM } from './k001604-mem.js';
import { K037122Renderer } from './k037122.js';
import { Timekeeper, TIMEKEEPER } from './timekeeper.js';
import { K056800Host, K056800 } from './sound.js';
import { CgBoard, CG_COMM, CG_SHARED } from './cgboard.js';

export { CG_COMM, CG_SHARED };

/** Read side of the system-register block: inputs, ADC status, DIPs. 64 KB, mirrored. */
export const SYSREG_READ = Object.freeze({ base: 0x7d000000, end: 0x7d00ffff });
/** Write side: LEDs, parallel data, EEPROM lines, sound/COM reset, watchdog, CG control. */
export const SYSREG_WRITE = Object.freeze({ base: 0x7d010000, end: 0x7d01ffff });
/** The CG window bounds and the device behind them live in `cgboard.js`, re-exported above. */

/** Bits the sysreg hardware decodes; the block repeats through its 64 KB. */
const SYSREG_DECODE = 0x7;

/**
 * I/O port 2 reads 0xFF with one line pulled low; every other read offset reads 0xFF.
 *
 * Port 2 is the one register the boot waits on: it polls 0x7D000002 every 16 ms
 * (`lbz -0x2F7E(r29)` with r29 = 0x7D002F80 at 0x8000A7130 and 0x8000A7148, `udelay(16000)`
 * between) and cannot continue while that line reads 1. The line is **bit 3**, settled from the
 * branch encodings rather than the mnemonics:
 *
 *   800a7138  rlwinm r4,r4,0x1c,0x1c,0x1f   ; byte bits 0-3 -> CR7 LT,GT,EQ,SO
 *   800a713c  mtcrf  1,r4                   ; CRM bit 7 selects CR7
 *   800a7140  bc     4,31,...               ; BO=00100: branch if CR[BI]==0; BI=31 = CR7.SO
 *   800a7158  bc     12,31,...              ; BO=01100: branch if CR[BI]==1; BI=31 = CR7.SO
 *
 * So the byte's bit 3 is the ready line, and `waitFor2dReady` tests this same constant, which is
 * what keeps the stub and the test from drifting apart.
 *
 * MAME is not a guide here: its `IN2` leaves bit 3 set, yet `probe27` shows the machine leaves the
 * poll anyway (frame 597), so the stub's byte is a port decision rather than a copy of the
 * emulator.
 *
 * The lines are active low, so an undriven port reads all ones, and bit 3 is the line the
 * software needs asserted ("ready"/"not busy"). What drove it on the cabinet is not established
 * and the software does nothing else with the byte, so `0xFF & ~SYSREG_PORT2_READY_BIT` is the
 * whole requirement: that one line low, every other lane idle.
 *
 * Port 3 is the ADC12138's status byte, and it is modelled now (`adc12138.js`): 0x70 from
 * MAME's `sysreg_r` case 3, bit 7 the JVS sense line probe 81 measured high, bit 3 the EEPROM's
 * DO (0 - this set has no x76f041), bit 2 EOC and bit 0 DO. The analog read at 0x80043E58 polls
 * exactly those two bits.
 *
 * The rest (ports 0/1, DIPs) are inputs the port does not model yet, so they read idle-high; a
 * modelled input replaces this case as it lands.
 */
export const SYSREG_PORT2_READY_BIT = 0x08;

function sysregRead8(offset, adc) {
  if ((offset & SYSREG_DECODE) === 0x3) return adcStatusByte(adc);
  return (offset & SYSREG_DECODE) === 0x2 ? 0xff & ~SYSREG_PORT2_READY_BIT : 0xff;
}

/**
 * Every sysreg write is accepted and ignored, except offset 5, which is recorded.
 *
 * 0x4 is System Register 1, and on this set it drives the ADC12138: `hornet.cpp`'s case 4 takes
 * the no-x76f041 branch (`cs_w`, `conv_w`, `di_w`, `sclk_w` from bits 3..0) because thrilldgkk
 * runs on `hornet_lan`, which never creates an X76F041. That is the whole of the analog read's
 * hardware side (`analog-inputs.js`).
 *
 * Bit 6 of the same byte is COMRES, the GN676 LAN board's reset line: `0x8000D138` clears it with
 * `andi. 0x00BF`, sets it with `ori 0x0040`, and stores the byte to 0x7D010004 both times
 * (`lan-board.js`). So one write has to reach both devices - the ADC in bits 3..0, the LAN reset
 * in bit 6 - which is why this function takes the board as well as the converter.
 *
 * 0x2 is the parallel-data register: on Silent Scope it drives a second ADC, which this port
 * does not model; on this set nothing in the boot path writes it.
 * 0x6 is the watchdog, bit 7 = WDTCLK: `udelay` writes 0,0,0x80 there on every pass purely
 * so the board does not reset (0x8000AA14..0x8000AA1C), and a browser port has no watchdog
 * to feed - which is why the old "nop the loop" patch fell through to the reset vector.
 * 0/1 are the 7-seg LEDs, 3 EEPROM/lamps, 4 sound + COM reset, 7 CG control; none of them gates
 * the boot and the peripherals behind them are not in this stub.
 *
 * 0x5 is the one write the port has to keep, because it is how `0x8008A78C` changes the volume:
 * three writes per pulse, 318 of them at boot (`volume.js`, `boot-handshake.md` §17). The driver
 * itself does nothing with the byte (`hornet.cpp` case 5 only logs it), so recording the last
 * value and the count is the whole of the modelled behaviour.
 */
function sysregWrite8(offset, value, soundControl, adc, lan) {
  const index = offset & SYSREG_DECODE;
  if (index === 0x4) {
    adc.cs_w((value >>> 3) & 1);
    adc.conv_w((value >>> 2) & 1);
    adc.di_w((value >>> 1) & 1);
    adc.sclk_w(value & 1);
    lan.setComres((value >>> 6) & 1);
    return;
  }
  if (index === 0x5) {
    soundControl.value = value & 0xff;
    soundControl.writes += 1;
  }
}

/**
 * The CG window is a real device now (`cgboard.js`), so there is no stub pair for it here.
 *
 * What the old stub asserted, and why it is gone: it returned 0 for every comm read and dropped
 * every write, on the grounds that "the PowerPC never reads this byte during boot" and the 7
 * writes only looked like board select. Both statements are still true of the boot - `probe28`
 * counted 0 comm reads and 7 comm writes - but the register has 32-bit semantics, and the bytes
 * those 7 writes carry were printed masked to 8 bits, so the upper lanes (bit 24 = shared bank,
 * bit 28 = DSP reset release) were never actually observed. Since the DSP is what loads and runs
 * the geometry program out of shared RAM, dropping those writes would drop the whole CG side, so
 * `konppc.cpp`'s handler is transcribed instead of guessed at.
 */

/**
 * Address-decoding view over the stubs, shaped like the bus the port will use. Unmapped
 * reads and writes throw, so a wrong address shows up at the call site instead of quietly
 * returning 0xff.
 *
 * Two windows have their own width. The K001604 register file is 16-bit (the only way the game
 * touches it), and the CG board is 32-bit: `konppc.cpp` installs 32-bit handlers for both the
 * shared RAM and the comm register, and which of the comm's two halves a write touches decides
 * what it does (`ACCESSING_BITS_24_31` vs `_16_23`). Those accesses therefore go straight to the
 * device with the lane already resolved, instead of being composed byte by byte. Everything else
 * is byte-wide, and `read16`/`read32` compose those windows big-endian, as the PowerPC sees them.
 */
export function createBusStub(options = {}) {
  const k001604 = new K001604RegFile();
  const vram = new K001604Ram();
  // The 2D layer reads its registers and both RAMs through this view; `draw()` is the renderer.
  const k037122 = new K037122Renderer(vram, k001604);
  const palette = new PaletteRam();
  // `options.nvram`: a cabinet's saved 8 KB Timekeeper image; omitted = the ROM set's factory one.
  const timekeeper = new Timekeeper(options.nvram);
  const sound = new K056800Host();
  const cgboard = new CgBoard();
  const adc = new Adc12138();
  const lan = new LanBoard();
  const soundControl = { value: 0, writes: 0 };

  const inRange = (addr, r) => addr >= r.base && addr <= r.end;

  function read8(addr) {
    const a = addr >>> 0;
    if (inRange(a, SYSREG_READ)) return sysregRead8(a - SYSREG_READ.base, adc);
    if (inRange(a, TIMEKEEPER)) return timekeeper.read8(a - TIMEKEEPER.base);
    if (inRange(a, K056800)) return sound.read8(a - K056800.base);
    if (inRange(a, CG_SHARED)) return cgboard.readShared8(a - CG_SHARED.base);
    if (inRange(a, CG_COMM)) return cgboard.readComm8(a - CG_COMM.base);
    if (inRange(a, LANC1) || inRange(a, LANC2)) return lan.read8(a);
    if (inRange(a, PALETTE_RAM)) return palette.read8(a - PALETTE_RAM.base);
    if (inRange(a, K001604_RAM)) return vram.read8(a - K001604_RAM.base);
    if (inRange(a, SYSREG_WRITE)) {
      throw new RangeError(`read8: 0x${a.toString(16)} is the write-only sysreg half`);
    }
    if (inRange(a, K001604_REGS)) {
      throw new RangeError(
        `read8: 0x${a.toString(16)} is the K001604 register file, a 16-bit port; use read16`,
      );
    }
    throw new RangeError(`read8: 0x${a.toString(16)} is outside the stub map`);
  }

  function write8(addr, value) {
    const a = addr >>> 0;
    if (inRange(a, SYSREG_WRITE)) return sysregWrite8(a - SYSREG_WRITE.base, value, soundControl, adc, lan);
    if (inRange(a, TIMEKEEPER)) return timekeeper.write8(a - TIMEKEEPER.base, value);
    if (inRange(a, K056800)) return sound.write8(a - K056800.base, value);
    if (inRange(a, CG_SHARED)) return cgboard.writeShared8(a - CG_SHARED.base, value);
    if (inRange(a, CG_COMM)) return cgboard.writeComm8(a - CG_COMM.base, value);
    if (inRange(a, LANC1) || inRange(a, LANC2)) return lan.write8(a, value);
    if (inRange(a, PALETTE_RAM)) return palette.write8(a - PALETTE_RAM.base, value);
    if (inRange(a, K001604_RAM)) return vram.write8(a - K001604_RAM.base, value);
    if (inRange(a, SYSREG_READ)) {
      throw new RangeError(`write8: 0x${a.toString(16)} is the read-only sysreg half`);
    }
    if (inRange(a, K001604_REGS)) {
      throw new RangeError(
        `write8: 0x${a.toString(16)} is the K001604 register file, a 16-bit port; use write16`,
      );
    }
    throw new RangeError(`write8: 0x${a.toString(16)} is outside the stub map`);
  }

  function read16(addr) {
    const a = addr >>> 0;
    if (inRange(a, K001604_REGS)) return k001604.read16(a - K001604_REGS.base);
    if (inRange(a, CG_SHARED)) return cgboard.readShared16(a - CG_SHARED.base);
    if (inRange(a, CG_COMM)) return cgboard.readComm16(a - CG_COMM.base);
    return ((read8(a) << 8) | read8(a + 1)) & 0xffff;
  }

  function write16(addr, value) {
    const a = addr >>> 0;
    if (inRange(a, K001604_REGS)) {
      const result = k001604.write16(a - K001604_REGS.base, value);
      // Register 0x30's low half is the char-RAM bank select (`k001604-mem.js`): the 2D init's
      // four clears and the RAM-test filler both write it, via `sth [0x74000032]`.
      if (a === CHAR_BANK_REG.address) vram.selectCharBank(value & CHAR_BANK_REG.mask);
      return result;
    }
    if (inRange(a, CG_SHARED)) return cgboard.writeShared16(a - CG_SHARED.base, value);
    if (inRange(a, CG_COMM)) return cgboard.writeComm16(a - CG_COMM.base, value);
    write8(a, (value >>> 8) & 0xff);
    write8(a + 1, value & 0xff);
  }

  function read32(addr) {
    const a = addr >>> 0;
    if (inRange(a, CG_SHARED)) return cgboard.readShared32(a - CG_SHARED.base);
    if (inRange(a, CG_COMM)) return cgboard.readComm32();
    return ((read8(a) << 24) | (read8(a + 1) << 16) | (read8(a + 2) << 8) | read8(a + 3)) >>> 0;
  }

  function write32(addr, value) {
    const a = addr >>> 0;
    if (inRange(a, CG_SHARED)) return cgboard.writeShared32(a - CG_SHARED.base, value >>> 0);
    if (inRange(a, CG_COMM)) return cgboard.writeComm32(value >>> 0);
    write8(a, (value >>> 24) & 0xff);
    write8(a + 1, (value >>> 16) & 0xff);
    write8(a + 2, (value >>> 8) & 0xff);
    write8(a + 3, value & 0xff);
  }

  return {
    read8, write8, read16, write16, read32, write32,
    k001604, vram, k037122, palette, timekeeper, sound, cgboard, adc, lan, soundControl,
  };
}
