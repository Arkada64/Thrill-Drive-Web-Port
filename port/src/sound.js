/**
 * K056800 sound chip, host-side port: 16 bytes at 0x7D030000-0x7D03000F.
 *
 * Evidence for the window: `hornet.cpp` line 959 —
 * `map(0x7d030000, 0x7d03000f).rw(m_k056800, FUNC(k056800_device::host_r),
 * FUNC(k056800_device::host_w))` — and the boot itself, whose queue handler at 0x800146B4
 * writes a four-byte packet here (`boot-handshake.md` §8).
 *
 * Register semantics are the device's own (`k056800.cpp`, `host_r`/`host_w`):
 *
 *   offset 0-3, read   sound-to-host registers 0 and 1 (offsets 2-3 read as 0)
 *   offset 0-3, write  host-to-sound registers 0-3, the command packet
 *   offset 4/5, write  front/rear volume, ignored by the device
 *   offset 6,   write  front/rear mute, ignored
 *   offset 7,   write  sound interrupt, raises the line if interrupts are enabled
 *
 * The two banks are separate: reading offset 0 does not return what was last written to
 * offset 0, it returns what the sound CPU has put in its own register. Nothing on the sound
 * side is modelled, so those read back 0 — which is what the handler's ready poll wants, since
 * it waits for bit 7 of offset 0 to be clear.
 *
 * The address is 8-bit wide with an `offset & 7` decode; the bus composes wider accesses.
 */

export const K056800 = Object.freeze({ base: 0x7d030000, end: 0x7d03000f });

export class K056800Host {
  /** Sound-to-host registers 0-1; the sound CPU would fill these, nothing does yet. */
  toHost = new Uint8Array(2);

  /** Host-to-sound registers 0-3, i.e. the last command packet written. */
  toSound = new Uint8Array(4);

  read8(offset) {
    const reg = offset & 7;
    return reg < 2 ? this.toHost[reg] : 0;
  }

  write8(offset, value) {
    const reg = offset & 7;
    if (reg < 4) this.toSound[reg] = value & 0xff;
    // 4/5 volume, 6 mute, 7 interrupt: stored nowhere, nothing on the sound side consumes them.
  }
}
