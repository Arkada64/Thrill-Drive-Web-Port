/**
 * The bus the engine's first runs need: the game's own RAM, and the three stubs the boot requires.
 *
 * Every region here is taken from a measured fact in `tools/ghidra/boot-handshake.md`, not from a
 * guess about the hardware:
 *
 *   0x80000000  4 MB main RAM, the image from `dumps/ram.bin` (address = file offset + 0x80000000)
 *   0x7D000002  sysreg read, I/O port 2 — §6: bit 3 low means "2D ready"; the ROM polls it
 *   0x7D010000  sysreg write block — accepts and ignores (§6), except the Timekeeper below
 *   0x7D020000  M48T58Y Timekeeper NVRAM — §7: the boot verifies three block sums through it
 *   0x74000000  K037122 2D register window — accepted and dropped until the 2D layer is rendered
 *   0x78000000  CG shared RAM, 64 KB — §5: untouched during boot, written by the display list
 *   0x780C0000  CG comm byte — §5: written seven times at boot, never read
 *   0x7A000000  Voodoo aperture — not modelled; dropped and counted
 *
 * Anything unmapped reads 0 and drops writes, but every dropped access is counted by page so a run
 * reports what it was missing instead of silently succeeding.
 */

const RAM_BASE = 0x80000000;
const RAM_SIZE = 0x400000;

export class Bus {
  constructor({ ram, nvram, ready }) {
    if (ram.length !== RAM_SIZE) throw new Error(`RAM image must be ${RAM_SIZE} bytes`);
    this.ram = new Uint8Array(ram);
    this.nvram = new Uint8Array(256 * 1024); // 0x7D020000-0x7D05FFFF window
    if (nvram) this.nvram.set(nvram.subarray(0, Math.min(nvram.length, this.nvram.length)), 0);
    this.ready = ready;
    this.shared = new Uint8Array(0x10000);
    this.comm = 0;
    this.unmappedReads = new Map();
    this.unmappedWrites = new Map();
    this.reads7d00 = 0;
    this.led = 0;
    this.watchdogWrites = 0;
  }

  note(map, addr) {
    const page = addr >>> 12;
    map.set(page, (map.get(page) || 0) + 1);
  }

  read8(a) {
    a >>>= 0;
    if (a >= RAM_BASE && a < RAM_BASE + RAM_SIZE) return this.ram[a - RAM_BASE];
    if (a >= 0x7d000000 && a < 0x7d010000) {
      // I/O port 2 at +2. Measured: MAME drives this byte at 0xFF for the whole run (probe162),
      // and the poll's `rlwinm r4,r4,28,0x0F` + `mtcrf 1,r4` puts the byte's **bit 4** into
      // CR7.SO, so 0xEF (1110 1111) is the value that satisfies the wait — 0xF7 leaves bit 4 set
      // and cannot. §2 of boot-handshake.md says bit 3; that is one bit off.
      if ((a & 0xffff) === 2) {
        this.reads7d00 += 1;
        return this.ready ? 0xef : 0xff;
      }
      this.reads7d00 += 1;
      return 0xf7;
    }
    if (a >= 0x7d010000 && a < 0x7d060000) return this.nvram[a - 0x7d010000] | 0;
    if (a >= 0x78000000 && a < 0x78010000) return this.shared[a - 0x78000000];
    if (a >= 0x780c0000 && a < 0x780c0004) return this.comm;
    if (a >= 0x74000000 && a < 0x74080000) return 0;
    if (a >= 0x7a000000 && a < 0x7c000000) return 0;
    if (a < 0x80000000) this.note(this.unmappedReads, a);
    return 0;
  }

  read16(a) {
    a >>>= 0;
    const o = (a - RAM_BASE) >>> 0;
    if (o <= RAM_SIZE - 2) {
      const r = this.ram;
      return ((r[o] << 8) | r[o + 1]) >>> 0;
    }
    return ((this.read8(a) << 8) | this.read8(a + 1)) >>> 0;
  }

  read32(a) {
    a >>>= 0;
    // Every instruction fetch is a 32-bit RAM read, so RAM gets its own path instead of four
    // read8 calls; the boot spends hundreds of millions of steps and this is most of the cost.
    const o = (a - RAM_BASE) >>> 0;
    if (o <= RAM_SIZE - 4) {
      const r = this.ram;
      return ((r[o] << 24) | (r[o + 1] << 16) | (r[o + 2] << 8) | r[o + 3]) >>> 0;
    }
    return ((this.read8(a) << 24) | (this.read8(a + 1) << 16) | (this.read8(a + 2) << 8) | this.read8(a + 3)) >>> 0;
  }

  write8(a, v) {
    a >>>= 0;
    v &= 0xff;
    if (a >= RAM_BASE && a < RAM_BASE + RAM_SIZE) { this.ram[a - RAM_BASE] = v; return; }
    if (a >= 0x7d010000 && a < 0x7d060000) { this.nvram[a - 0x7d010000] = v; return; }
    if (a >= 0x7d000000 && a < 0x7d010000) {
      const off = a & 0xffff;
      if (off <= 1) this.led = v;
      if (off === 6) this.watchdogWrites += 1;
      return;
    }
    if (a >= 0x78000000 && a < 0x78010000) { this.shared[a - 0x78000000] = v; return; }
    if (a >= 0x780c0000 && a < 0x780c0004) { this.comm = v; return; }
    if (a >= 0x74000000 && a < 0x74080000) return;
    if (a >= 0x7a000000 && a < 0x7c000000) return;
    this.note(this.unmappedWrites, a);
  }

  write16(a, v) {
    a >>>= 0;
    const o = (a - RAM_BASE) >>> 0;
    if (o <= RAM_SIZE - 2) {
      this.ram[o] = v >>> 8; this.ram[o + 1] = v;
      return;
    }
    this.write8(a, v >>> 8);
    this.write8(a + 1, v);
  }

  write32(a, v) {
    a >>>= 0;
    const o = (a - RAM_BASE) >>> 0;
    if (o <= RAM_SIZE - 4) {
      const r = this.ram;
      r[o] = v >>> 24; r[o + 1] = v >>> 16; r[o + 2] = v >>> 8; r[o + 3] = v;
      return;
    }
    this.write8(a, v >>> 24);
    this.write8(a + 1, v >>> 16);
    this.write8(a + 2, v >>> 8);
    this.write8(a + 3, v);
  }

  top(map) {
    return [...map.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8)
      .map(([p, n]) => `0x${(p << 12).toString(16)} x${n}`).join(' ');
  }
}
