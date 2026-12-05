/**
 * National Semiconductor ADC12138 - 12-bit plus sign serial A/D with an 8-channel MUX.
 *
 * The board's analog inputs are a device, not a port invention. `hornet.cpp` wires one up
 * (`ADC12138(config, m_adc12138); m_adc12138->set_ipt_convert_callback(...)`) and the PowerPC
 * reaches it through two sysreg bytes:
 *
 *   `sysreg_w` case 4, the branch taken when `m_x76f041` is null:
 *       m_adc12138->cs_w(BIT(data, 3));
 *       m_adc12138->conv_w(BIT(data, 2));
 *       m_adc12138->di_w(BIT(data, 1));
 *       m_adc12138->sclk_w(BIT(data, 0));
 *   `sysreg_r` case 3:
 *       r = 0x70;                                    // undriven lines, idle high
 *       r |= m_jvs_host->sense() << 7;
 *       if (m_x76f041) r |= m_x76f041->read_sda() << 3;
 *       r |= m_adc12138->do_r() | (m_adc12138->eoc_r() << 2);
 *
 * `thrilldgkk` runs on `hornet_lan` -> `hornet()` + the LAN board, with no `X76F041`, so bit 3 is
 * always 0 and case 4 really does drive the ADC. Probe 81 reads 0x7D000003 = `0xF4` during the
 * boot: 0x70 | bit 7 (JVS sense) | bit 2 (EOC, i.e. a conversion has been started and not yet
 * ended by a CS pulse). The state machine below is `adc1213x.cpp` transcribed, including its
 * `(int)(input * 2047.0)` arithmetic, so the numbers match the machine bit for bit rather than
 * approximately.
 *
 * Serial protocol, as far as this board uses it: CS low, then eight rising edges of SCLK clock DI
 * into `inputShift`; CS going high decodes that byte. A low nibble of 0 is a conversion command
 * whose high nibble is the channel select; anything else is a configuration command (0x08 auto
 * cal, 0x0E acquisition time, 0x8D data out with sign, 0x0F user mode). The conversion happens on
 * that CS edge, so the data the program reads during one call belongs to the channel it sent on
 * the *previous* call - which is why `0x80043B24` starts with a throwaway read.
 *
 * The result is a 12-bit value sign-extended to 13 bits (MSB first), which is what makes the
 * program's `bit 12 set` test a "negative reading, discard it" test.
 */

/**
 * MAME's `convert` switch: single-ended MUX addresses to callback indices. 0xC is CH1, not CH4 -
 * the address bits are not in channel order.
 */
const SINGLE_ENDED = Object.freeze(
  new Map([
    [0x8, 0],
    [0xc, 1],
    [0x9, 2],
    [0xd, 3],
    [0xa, 4],
    [0xe, 5],
    [0xb, 6],
    [0xf, 7],
  ]),
);

/**
 * `thrilld_gp`'s analog inputs, in the order `adc12138_input_callback` indexes them: ANALOG1 is the
 * steering wheel (`PORT_BIT(0x7ff, 0x3ff, ...)`, so a cabinet with nobody at the wheel reads
 * 0x3FF), ANALOG2 the gas pedal and ANALOG3 the brake, both defaulting to 0x000. The handbrake and
 * clutch (ANALOG4/ANALOG5) belong to the `thrilld_gk`/`thrilld_ge` variants and are not declared
 * for this set, so callback indices 3 and 4 read 0 - which is also what `read_safe(0)` gives a
 * missing port.
 */
export const ADC12138_ANALOG = Object.freeze([0x3ff, 0x000, 0x000, 0x000, 0x000]);

/**
 * The static part of `sysreg_r(3)`: 0x70 (undriven lines) plus bit 7, the JVS `sense()` line that
 * probe 81 measured high. Bit 3 (EEPROM DO) stays 0 because this set has no x76f041.
 */
export const SYSREG_STATUS_STATIC = 0xf0;

/** `adc12138_input_callback`: a fraction of full scale, exactly as the driver computes it. */
function inputFraction(analog, index) {
  return index < analog.length ? analog[index] / 2047.0 : 0.0;
}

export class Adc12138 {
  /** `device_start`. */
  cycle = 0;
  dataIn = 0;
  dataOut = 0;
  inputShift = 0;
  outputShift = 0;
  endConv = 0;

  /** `device_reset`: 12-bit MSB first, data out with sign, 10-clock acquisition. */
  convMode = 0;
  dataOutSign = 1;
  autoCal = 0;
  autoZero = 0;
  acqTime = 1;

  constructor(analog = ADC12138_ANALOG) {
    this.analog = analog;
  }

  di_w(data) {
    this.dataIn = data & 1;
  }

  sclk_w(data) {
    if ((data & 1) === 0) return;
    this.inputShift = ((this.inputShift << 1) | this.dataIn) & 0xffff;
    this.dataOut = this.outputShift & 1;
    this.outputShift >>= 1;
    this.cycle += 1;
  }

  conv_w(data = 0) {
    this.endConv = 1;
  }

  cs_w(data) {
    if ((data & 1) === 0) return;
    if (this.cycle >= 7) {
      const mode = this.inputShift >> (this.cycle - 8);
      switch (mode & 0xf) {
        case 0x0:
          this.convert((mode >> 4) & 0xf);
          break;
        case 0x1:
        case 0x4:
        case 0x5:
          // MAME `fatalerror`s on these; the game never sends them, so a throw is the honest port.
          throw new RangeError(`ADC12138: conversion mode 0x${mode.toString(16)} is not modelled`);
        default:
          this.configure(mode);
      }
    }
    this.cycle = 0;
    this.inputShift = 0;
    this.endConv = 0;
  }

  do_r() {
    return this.dataOut & 1;
  }

  eoc_r() {
    return this.endConv & 1;
  }

  /** The configuration commands, exactly the four `adc1213x.cpp` decodes. */
  configure(mode) {
    switch (mode) {
      case 0x08: // L L L L H L L L - auto cal
        this.autoCal = 1;
        return;
      case 0x0e: // L L L L H H H L - 6 CCLK acquisition
        this.acqTime = 0;
        return;
      case 0x8d: // H L L L H H L H - data out with sign
        this.dataOutSign = 1;
        return;
      case 0x0f: // L L L L H H H H - user mode
        return;
      default:
        throw new RangeError(`ADC12138: unknown config mode 0x${mode.toString(16)} (MAME fatalerrors)`);
    }
  }

  /** `adc1213x.cpp`'s `convert`, including the double round trip the driver's callback implies. */
  convert(channel) {
    const index = SINGLE_ENDED.get(channel);
    if (index === undefined) {
      throw new RangeError(`ADC12138: unsupported channel 0x${channel.toString(16)}`);
    }
    let inputValue = Math.trunc(inputFraction(this.analog, index) * 2047.0);
    let bits = 12;
    if (this.dataOutSign !== 0) {
      inputValue |= (inputValue & 0x800) << 1;
      bits += 1;
    }
    this.outputShift = 0;
    for (let i = 0; i < bits; i += 1) {
      if ((inputValue & (1 << (bits - 1 - i))) !== 0) this.outputShift |= 1 << i;
    }
    this.dataOut = this.outputShift & 1;
    this.outputShift >>= 1;
  }
}

/** `sysreg_r(3)`: the status byte the bit-bang polls (DO in bit 0, EOC in bit 2). */
export function adcStatusByte(adc) {
  return (SYSREG_STATUS_STATIC | adc.do_r() | (adc.eoc_r() << 2)) & 0xff;
}
