/**
 * `udelay(us)` at 0x8000A9D4 — the machine's only wait primitive, plus the watchdog byte it feeds.
 *
 * Two callers need it and they are in different modules: the boot's 2D-ready poll (`boot.js`) and
 * the sound-control pulse routine (`volume.js`), which the ROM writes as three register accesses
 * with `udelay(15)` between them. It lives here so neither module has to import the other.
 *
 *   8000a9f8  lis   r6,0x7d01
 *   8000aa00  addic r28,r6,0x2f70   ; r28 = 0x7d012f70
 *   8000aa08  li    r26,0x80        ; WDTCLK
 *   8000aa14  stb   r29,[r28-12138] ; 0x7d010006 = 0   (r29 = 0)
 *   8000aa18  stb   r29,[r28-12138] ; 0x7d010006 = 0
 *   8000aa1c  stb   r26,[r28-12138] ; 0x7d010006 = 0x80
 *
 * So the byte is offset 6 of the write-only sysreg block: `sysreg_w` case 6 in `hornet.cpp`,
 * `m_watchdog->reset_line_w(BIT(data, 7))`. The routine kicks it twice in the same pass and then
 * again whenever it comes back around, purely so the board does not reset while it waits.
 *
 * The port keeps the writes (the stub accepts and drops them, like every other unmodelled sysreg
 * write) but models the wait as elapsed virtual time on `clock.us` instead of a timebase spin: a
 * browser port has no CPU clock yet, and a busy loop would burn a frame doing nothing. When the
 * CPU core lands this becomes the real timebase wait and the signature does not change.
 */

import { SYSREG_WRITE } from './sysreg.js';

/**
 * Watchdog, bit 7 = WDTCLK (`sysreg_w` case 6: `m_watchdog->reset_line_w(BIT(data, 7))`).
 *
 * `0x80` is the kick, so the ROM writes 0, 0, 0x80 through its wait loop. The port writes them too;
 * the stub accepts and drops them, and there is no reset line to starve either way.
 */
export const WATCHDOG = SYSREG_WRITE.base + 0x6;

/** `udelay(us)` at 0x8000A9D4, in microseconds. */
export function udelay(bus, clock, us) {
  bus.write8(WATCHDOG, 0x00);
  bus.write8(WATCHDOG, 0x00);
  bus.write8(WATCHDOG, 0x80);
  clock.us += us;
}
