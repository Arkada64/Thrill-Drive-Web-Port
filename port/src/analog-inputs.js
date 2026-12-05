/**
 * `0x80043B24` and `0x80043E58`: the analog read the init call at `0x80002258` reaches.
 *
 * `0x80043E58(channel)` is a serial transfer against the sysreg bytes `adc12138.js` describes:
 *
 *   80043e9c  lbz  r0,0x08(r23) / and r0,r0,0xF0 / stb r0,0x08(r23)   ; shadow &= 0xF0
 *   80043eb8  stb  r0,-0x2F6C(r24)                                   ; 0x7D010004 = shadow
 *   80043ec4  lbz  r0,-0x2F7D(r28) / mtcrf 0x01                      ; CR7 <- status 0x7D000003
 *   80043ec8  rlwinm r26,r26,1,0xFFFE / bnso                          ; r26 = (r26<<1) | DO
 *   80043ee0  mtcrf 0x01,r4 / bge                                    ; CR7.LT = channel bit 7
 *   80043ef0  SCLK 0, SCLK 1, SCLK 0 with DI = that bit              ; one clocked bit
 *   80043f44  ori r0,r0,4 / stb                                      ; CONV high
 *   80043f60  bnso                                                   ; sample DO
 *   80043f7c  ori r0,r0,1 / stb                                      ; SCLK pulse
 *   80043fc4  ori r0,r0,8 / stb                                      ; CS high: the conversion runs
 *   80043fc8  addi r3,r31,0                                          ; the value is returned
 *
 * The bit numbering is settled by the branch encodings, not by the mnemonics: `mtcrf 1,rX` loads
 * CR7 from the *low* nibble of rX (CRM bit 7 selects CR7), so CR7.LT is value bit 3, GT bit 2, EQ
 * bit 1 and SO bit 0. That makes the status tests bit 0 = DO (the `bnso` samples), bit 2 = EOC
 * (the `bgt` that skips the ready wait), and bits 1/3 the EEPROM lines this set does not have.
 * The same rule makes `rlwinm r0,r0,20,0x0F` + `bnso` a test of **bit 12**, the conversion's sign
 * bit, which is why a negative reading is stored as zero.
 *
 * Eight bits of `channel` go out (bit 7 first, which is the start bit), then thirteen come back:
 * eight during the first phase and five during the second, so `r31` ends up holding the whole
 * 13-bit result. The conversion itself starts on the CS edge at the *end* of the call, so the bits
 * read here convert what the caller sent last time - the reason `0x80043B24` begins with a
 * throwaway read of 0x80.
 *
 * `0x80043B24(block+0x20)` is that wrapper:
 *
 *   80043b38  li r3,0x80 / bl 0x80043E58          ; thrown away
 *   80043b40  li r3,0xC0 / bl 0x80043E58 / sth 0x00(r31)
 *   80043b4c  li r3,0x90 / bl 0x80043E58 / sth 0x02(r31)
 *   80043b58  li r3,0xD0 / bl 0x80043E58 / sth 0x04(r31)
 *   80043b64  li r3,0xA0 / bl 0x80043E58 / sth 0x06(r31)
 *   80043b70  li r3,0x80 / bl 0x80043E58 / sth 0x08(r31)
 *   80043b78  lhz/rlwinm/mtcrf/bnso per halfword        ; bit 12 set -> store 0
 *
 * On the cabinet the six calls make block+0x20 read 0x03FF and the other four 0x0000 (`probe 80`,
 * frames 485-520): 0x80 converts CH0 (the steering wheel's 0x3FF default) and lands in slot 0,
 * 0xC0 converts CH1 (gas, 0x000) into slot 1, 0x90 CH2 (brake) into slot 2, and 0xD0/0xA0 CH3/CH4,
 * which this set does not declare, into slots 3 and 4.
 */

/** The write side of the ADC's serial lines: `sysreg_w` offset 4, i.e. 0x7D010004. */
export const ANALOG_LINE_PORT = 0x7d010004;
/** The status byte: `sysreg_r` offset 3, i.e. 0x7D000003. */
export const ANALOG_STATUS_PORT = 0x7d000003;
/** `global+0x08` is the latch's shadow: every write goes through it, bits 3..0 = CS,CONV,DI,SCLK. */
export const ANALOG_SHADOW = 0x08;
/** Where `0x80043B24` stores the five results. */
export const ANALOG_BANK = 0x20;

/** The five channels, in the order `0x80043B24` stores them. */
export const ANALOG_BANK_CHANNELS = Object.freeze([0xc0, 0x90, 0xd0, 0xa0, 0x80]);
/** The throwaway read that makes the pipeline start on the right channel. */
export const ANALOG_WARMUP_CHANNEL = 0x80;

const writeHalf = (bytes, at, value) => {
  bytes[at] = (value >>> 8) & 0xff;
  bytes[at + 1] = value & 0xff;
};

/**
 * `0x80043E58`: one serial transfer. `state.global` holds the latch shadow, and the ADC itself sits
 * behind the bus (see `sysreg.js`), so this is the routine's own byte traffic.
 */
export function readAnalogChannel(bus, global, channel) {
  let shadow = global.read8(ANALOG_SHADOW) & 0xf0;
  global.write8(ANALOG_SHADOW, shadow);
  bus.write8(ANALOG_LINE_PORT, shadow);

  let received = 0;
  let sending = channel & 0xff;
  for (let i = 0; i < 8; i += 1) {
    received = (received << 1) & 0xfffe;
    if ((bus.read8(ANALOG_STATUS_PORT) & 0x01) !== 0) received = (received | 1) & 0xffff;
    const di = (sending >>> 7) & 1;
    const idle = di ? 0x02 : 0x00;
    const clock = di ? 0x03 : 0x01;
    bus.write8(ANALOG_LINE_PORT, shadow | idle);
    bus.write8(ANALOG_LINE_PORT, shadow | clock);
    bus.write8(ANALOG_LINE_PORT, shadow | idle);
    sending = (sending << 1) & 0xff;
  }

  shadow |= 0x04;
  global.write8(ANALOG_SHADOW, shadow);

  let value = (received << 1) & 0xfffe;
  bus.write8(ANALOG_LINE_PORT, shadow);
  for (let i = 0; i < 5; i += 1) {
    if (i > 0) value = (value << 1) & 0xfffe;
    if ((bus.read8(ANALOG_STATUS_PORT) & 0x01) !== 0) value = (value | 1) & 0xffff;
    bus.write8(ANALOG_LINE_PORT, shadow);
    bus.write8(ANALOG_LINE_PORT, shadow | 0x01);
    bus.write8(ANALOG_LINE_PORT, shadow);
  }

  shadow |= 0x08;
  global.write8(ANALOG_SHADOW, shadow);
  bus.write8(ANALOG_LINE_PORT, shadow);

  return value & 0xffff;
}

/**
 * `0x80043B24`: the warm-up read, then the five channels into `block+0x20`, `+0x22`, `+0x24`,
 * `+0x26`, `+0x28`, zeroing any reading whose bit 12 (the sign) is set.
 */
export function readAnalogBank(bus, global, block) {
  readAnalogChannel(bus, global, ANALOG_WARMUP_CHANNEL);
  return ANALOG_BANK_CHANNELS.map((channel, index) => {
    const raw = readAnalogChannel(bus, global, channel);
    const negative = (raw & 0x1000) !== 0;
    const value = negative ? 0 : raw;
    writeHalf(block, ANALOG_BANK + 2 * index, value);
    return { channel: `0x${channel.toString(16)}`, raw, value, negative };
  });
}
