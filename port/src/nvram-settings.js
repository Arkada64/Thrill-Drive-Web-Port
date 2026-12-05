/**
 * The NVRAM settings image, as read and unpacked by `0x80046658` (init call 3 of 16).
 *
 * `0x800469A0` is not a generic memcpy: it adds `r3` to `[r2+1316]`, the NVRAM base pointer, and
 * copies `r4` bytes to `r5`. So every `bl 0x800469a0` in this tree is a *read from the Timekeeper
 * window* into RAM:
 *
 *   80046664  bl 0x8004788c   ; 0x10  bytes from 0x7d020010 -> runtime block +0x10
 *   80046668  bl 0x800474b8   ; 0x38  bytes from 0x7d020020 -> the settings record (block 1)
 *   8004666c  bl 0x800474a4   ; 0x2d0 bytes from 0x7d020058 -> score/name buffer (block 2)
 *   80046670  bl 0x80047470   ; 0x5c0 bytes from 0x7d0205f8 -> history buffer (block 3)
 *
 * 0x800474A4 is `b 0x80048bfc` (a tail call) and 0x80047470 calls 0x800472bc then 0x80047194, so
 * the four reads are really two plain copies and two copies-then-check.
 *
 * The three lengths are exactly the port's checksum blocks 1, 2 and 3 from `timekeeper.js`, which
 * is the consistency check that identified them in the first place: 0x20 + 0x38 = 0x58 (block 2),
 * 0x58 + 0x2D0 = 0x328, and 0x5F8 + 0x5C0 = 0xBB8.
 */

/** NVRAM window base, as the game's `[r2+1316]` pointer resolves to. */
export const NVRAM_BASE = 0x7d020000;

/** The four reads `0x80046658` performs, in call order. */
export const NVRAM_READS = Object.freeze([
  // 80047894 `addic r5,r1,0x40` + `li r3,0x10` / `li r4,0x10`: 16 bytes to the *runtime block at
  // +0x10*, which `0x800474B8` also writes, so both land in the same array.
  { at: 0x8004788c, nvram: 0x010, length: 0x010, into: 'runtime', offset: 0x10 },
  { at: 0x800474b8, nvram: 0x020, length: 0x038, into: 'record', offset: 0 },
  { at: 0x80048bfc, nvram: 0x058, length: 0x2d0, into: 'scores', offset: 0 },
  { at: 0x800472bc, nvram: 0x5f8, length: 0x5c0, into: 'history', offset: 0 },
]);

/** The settings record: NVRAM 0x20, 0x38 bytes - checksum block 1 itself. */
export const SETTINGS_RECORD = Object.freeze({ nvram: 0x020, length: 0x038 });

/**
 * `0x800469A0` with `r3 = 0x20`, `r4 = 0x38`: the record every settings routine works on.
 *
 * The routines do not read a RAM "live record" of their own. `[r2+1316]` is the RAM mirror of the
 * whole 8 KB image - probe 79 reads the pointer as 0x802FDD74, whose first bytes are the image's
 * `47 4B 37 31 33 ...` - and `0x800469A0` adds the NVRAM offset to it whenever it copies. So every
 * caller takes a fresh 0x38-byte copy out of the mirror, which is why this returns a new array.
 *
 * `0x80052554`, `0x80052E78`, `0x80052F10` and the second half of `0x80046658` all start this way.
 */
export function readSettingsRecord(bus) {
  const record = new Uint8Array(SETTINGS_RECORD.length);
  for (let i = 0; i < record.length; i += 1) {
    record[i] = bus.read8(NVRAM_BASE + SETTINGS_RECORD.nvram + i);
  }
  return record;
}

/**
 * `0x800474B8` - unpack the 0x38-byte record into the runtime settings block (`[r2+4]`).
 *
 * The pattern repeats: `lbz r0,[r1+..] ; cmplwi .. ; stb r0,[r3+..] ; ble` keeps small values and
 * substitutes a default for anything out of range. Byte 81 of the runtime block is a selector the
 * unpack reads (it is written elsewhere), and several clamps derive from it.
 *
 * `max`/`min` are the limits from the `cmplwi`, `clamp` the value written when the test fails
 * (a function is evaluated against the runtime block). `force` means the value is kept only when
 * it already equals `clamp`. `then` applies the extra condition some fields carry.
 */
export const SETTINGS_FIELDS = Object.freeze([
  { from: 0x00, to: 109, max: 0x07, clamp: 3 },
  { from: 0x01, to: 110, force: true, clamp: 0 },
  { from: 0x02, to: 111, force: true, clamp: 0 },
  { from: 0x03, to: 112, max: 0x01, clamp: (g) => (g[81] === 0 ? 1 : 0) },
  { from: 0x04, to: 114, max: 0x01, clamp: (g) => (g[81] >= 3 ? 1 : 0) },
  {
    from: 0x05,
    to: 119,
    max: 0x01,
    clamp: (g) => (g[81] >= 1 ? 1 : 0),
    // 80047584: `cmplwi cr5,r5,4` + `stb r0,[r3+119]` - a four-player cabinet always allows it.
    then: (value, g) => (g[81] === 4 ? 1 : value),
  },
  // 800475A4: the value must be one of 5, 10, 15 or 20, else 15.
  { from: 0x06, to: 120, allowed: [5, 10, 15, 20], clamp: 0x0f },
  { from: 0x07, to: 121, max: 0x01, clamp: (g) => (g[81] === 1 ? 1 : 0) },
  { from: 0x08, to: 122, max: 0x03, clamp: 2 },
  { from: 0x09, to: 123, max: 0x01, clamp: 1 },
  { from: 0x0a, to: 117, max: 0x01, clamp: (g) => (g[81] >= 3 ? 1 : 0) },
  { from: 0x0b, to: 124, max: 0x01, clamp: 0 },
  {
    from: 0x0c,
    to: 125,
    max: 0x01,
    clamp: 0,
    // 80047648-0x8004767C: kept only for selector 2 or 4.
    then: (value, g) => (g[81] === 4 || g[81] === 2 ? value : 0),
  },
  { from: 0x10, to: 106, max: 0x1e, clamp: 0x14 },
  { from: 0x11, to: 103, max: 0x02, clamp: 0 },
  { from: 0x12, to: 107, max: 0x01, clamp: 1 },
  { from: 0x13, to: 108, max: 0x01, clamp: 1 },
  { from: 0x14, to: 96, max: 0x01, clamp: 0 },
  { from: 0x15, to: 97, max: 0x01, clamp: 0 },
  { from: 0x16, to: 100, max: 0x1f, clamp: 0x0f },
  { from: 0x17, to: 101, max: 0x1f, clamp: 0x0f },
  { from: 0x18, to: 98, min: 0x01, max: 0x10, clamp: 2 },
  { from: 0x19, to: 99, min: 0x01, max: 0x10, clamp: 2 },
  // 80047814: `extsb.` - this one is read signed from the record.
  { from: 0x1c, to: 266, min: 0, max: 3, clamp: 0, signed: true },
  { from: 0x20, to: 90, max: 0x01, clamp: 1 },
  { from: 0x21, to: 91, max: 0x01, clamp: 1 },
  { from: 0x22, to: 92, max: 0x01, clamp: 0 },
  { from: 0x23, to: 93, max: 0x02, clamp: 1 },
  { from: 0x24, to: 94, max: 0x01, clamp: 0 },
  { from: 0x25, to: 95, max: 0x05, clamp: 0 },
  { from: 0x26, to: 126 },
]);

/**
 * `0x80047830-0x80047868` - signed halfwords out of the record.
 *
 *   80047834  lha r4,[r1+118]  ; record +0x36
 *   8004783c  stb r4,[r3+89]   ; one byte: this one is a `stb`, so only the low byte lands
 *   80047840  lha r3,[r1+104]  ; record +0x28 ...
 *   8004784c  sth r3,[r4+128]  ; ... and these five are `sth` into the player block
 *
 * `bytes` is the store width, because the difference is visible in RAM.
 */
export const SETTINGS_WORDS = Object.freeze([
  { from: 0x36, to: 89, into: 'runtime', bytes: 1 },
  { from: 0x28, to: 128, into: 'players', bytes: 2 },
  { from: 0x2a, to: 130, into: 'players', bytes: 2 },
  { from: 0x2c, to: 132, into: 'players', bytes: 2 },
  { from: 0x2e, to: 134, into: 'players', bytes: 2 },
  { from: 0x30, to: 136, into: 'players', bytes: 2 },
]);

/**
 * The RAM buffers the four reads fill, sized from the read lengths.
 *
 * They start zeroed, which is the same blank the Timekeeper starts from: the ROM set's factory image
 * is zero beyond its 16-byte header (`timekeeper.js`), and every byte these four copies cover is
 * overwritten by `readSettingsImage` before any of them is read. The bytes no copy covers
 * (`runtime[0x00..0x0F]` and `runtime[0x20..0x11F]`) stay zero; one of them, `runtime[0x51]` (index
 * 81), is read as the selector several clamps use, and the machine's value there is written by a
 * routine this port has not ported, so it is left at zero rather than invented.
 *
 * The settings record these copies carry is not blank on a booted cabinet - it is the Timekeeper's
 * own bytes at 0x20, read by `readSettingsRecord` below rather than kept in a buffer of its own.
 */
export function createSettingsImage() {
  return {
    runtime: new Uint8Array(0x120),
    record: new Uint8Array(0x38),
    scores: new Uint8Array(0x2d0),
    history: new Uint8Array(0x5c0),
    // 0x8A, not 0x88: `SETTINGS_WORDS` writes the last halfword at 0x88 and `0x80042E94` reads it
    // back with `lha`, so the block has to hold bytes 0x88 and 0x89. 0x8A is the highest byte any
    // ported routine touches; the block's real extent on the machine is not measured.
    players: new Uint8Array(0x8a),
  };
}

/**
 * `0x80046658`'s four `0x800469A0` reads: copy each NVRAM region into its RAM buffer.
 *
 * The 16-byte read targets the runtime block at +0x10, so it lands in the same array the unpack
 * writes; that is why `runtime` is the destination for both.
 */
export function readSettingsImage(bus, image) {
  let bytes = 0;
  for (const read of NVRAM_READS) {
    const dest = image[read.into];
    for (let i = 0; i < read.length; i += 1) dest[read.offset + i] = bus.read8(NVRAM_BASE + read.nvram + i);
    bytes += read.length;
  }
  return bytes;
}

/**
 * `0x80045F08` - is the clock stopped? Reads 0x7d021ff9 and returns 1 when bit 0 is set
 * (`rlwinm r0,r0,0x1c,0x1c,0x1f` + `mtcrf 0x1` + `bltlr cr7`, i.e. CR7.LT, is bit 0).
 *
 * MAME maps the M48T58 registers at 0x7d021ff8-0x7d021fff, so this is the RTC's control/second
 * byte; the port models it as the bus byte it is rather than asserting which datasheet bit it is.
 */
export function clockStopped(bus) {
  return (bus.read8(0x7d021ff9) & 0x01) !== 0;
}

/**
 * The date table `0x80046D68` indexes through `[r2+1320]`, which resolves to **0x8017DC10** (read out
 * of the RAM dump): four leap-cycle offsets followed by twelve 0-based month starts, then 365.
 *
 * `lwzx r3,r4,r3` with `r3 = (years_since_1980 & 3) << 2` picks the cycle offset, and
 * `lwz r5,[r5+12]` with `r5 = base + month*4` picks the month start at `table[month + 3]` - which is
 * `DAY_TABLE[4]` = 0 for January, so the month is 1-based.
 */
export const DAY_TABLE_ADDRESS = 0x8017dc10;
export const DAY_TABLE = Object.freeze([0, 366, 731, 1096, 0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365]);

/** `0x800460C0-0x800460E8`: the twelve month lengths, February replaced by 0x1D in a leap year. */
export const MONTH_LENGTH = Object.freeze([31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);

/** The history block: a 364-slot day ring at NVRAM 0x5F8 (checksum block 3). */
export const HISTORY = Object.freeze({
  firstSlot: 0x0e,
  endSlot: 0x5ba,
  dayField: 0x0c,
  slots: 0x16c,
  nvram: 0x5f8,
  length: 0x5c0,
});

/** M48T58 registers, as `0x80046328` reads them (0x7d021ff9-0x7d021fff). */
export const RTC_REGISTERS = Object.freeze({
  seconds: 0x1ff9,
  minutes: 0x1ffa,
  hours: 0x1ffb,
  weekday: 0x1ffc,
  day: 0x1ffd,
  month: 0x1ffe,
  year: 0x1fff,
});

/**
 * The per-register decode in `0x80046328`, transcribed as written:
 *
 *   80046340  rlwinm r4,r5,0x1f,0x1,0x1c   ; (b >> 1) & 0x7e
 *   80046344  srwi   r5,r5,0x4            ; b >> 4
 *   80046348  addc   r4,r5,r4
 *   80046350  addc   r4,r5,r4             ; the tens digit counts twice
 *   8004634c  clrlwi r0,r0,0x1c           ; b & 0xf
 *   80046354  addc   r0,r4,r0
 *
 * It is not BCD: `0x59` decodes to 63, not 59. That is why `0x800460A8` carries out of range
 * (over 59 seconds, over 23 hours, past a month's length) instead of trusting the registers, and
 * the port keeps the arithmetic rather than "fixing" it.
 */
export function decodeRtcByte(byte) {
  return 2 * (byte >> 4) + ((byte >> 1) & 0x7e) + (byte & 0x0f);
}

/** `0x800460C0` + `0x80046124`: February is 29 when the year divides by four. */
export function monthLength(month, year) {
  return month === 2 && year % 4 === 0 ? 29 : MONTH_LENGTH[month - 1] ?? 31;
}

/**
 * `0x800460A8` - broken-down time from the RTC, refined by the history block's own time bytes.
 *
 *   80046358  stw r0,[r3+0]    ; year      from 0x7d021fff
 *   8004637c  stw r0,[r3+4]    ; month     from 0x7d021ffe
 *   800463a0  stw r0,[r3+8]    ; day       from 0x7d021ffd
 *   800463b0  stw r0,[r3+12]   ; weekday   from 0x7d021ffc, masked to three bits
 *   800463d4  stw r0,[r3+16]   ; hours     from 0x7d021ffb
 *   800464??  stw r0,[r3+20]   ; minutes   from 0x7d021ffa
 *   80046138  addc r0,r0,r4    ; seconds += history[1]
 *   8004614c  addc r6,r6,r4    ; minutes += history[2]
 *   80046160  addc r5,r5,r4    ; hours   += history[3]
 */
export function readClock(bus, image) {
  const at = (register) => bus.read8(NVRAM_BASE + register);
  const clock = {
    year: decodeRtcByte(at(RTC_REGISTERS.year)),
    month: decodeRtcByte(at(RTC_REGISTERS.month)),
    day: decodeRtcByte(at(RTC_REGISTERS.day)),
    weekday: at(RTC_REGISTERS.weekday) & 0x07,
    hours: decodeRtcByte(at(RTC_REGISTERS.hours)),
    minutes: decodeRtcByte(at(RTC_REGISTERS.minutes)),
    seconds: decodeRtcByte(at(RTC_REGISTERS.seconds)),
  };

  clock.seconds += image.history[1];
  clock.minutes += image.history[2];
  clock.hours += image.history[3];
  return normalizeClock(clock);
}

/**
 * `0x8004612C-0x80046314` - the carry cascade. Seconds past 59 push minutes, minutes past 59 push
 * hours, hours past 23 push the day (and the weekday, wrapping at 6), the day past the month's
 * length pushes the month, and the month past 12 pushes the year.
 *
 * The routine's odd ends are kept: the weekday wraps to 0 after 6, the year wraps to 0 above 99 and
 * to 99 below 0 (`0x800462EC` / `0x80046300`), and a day below 1 becomes 1.
 */
export function normalizeClock(clock) {
  if (clock.seconds > 59) {
    clock.seconds -= 60;
    clock.minutes += 1;
  }
  if (clock.minutes > 59) {
    clock.minutes -= 60;
    clock.hours += 1;
  }
  if (clock.hours > 23) {
    clock.hours -= 24;
    clock.weekday = clock.weekday >= 6 ? 0 : clock.weekday + 1;
    clock.day += 1;
  }
  if (clock.month < 1) clock.month = 12;
  if (clock.month > 12) {
    clock.month = 1;
    clock.year += 1;
  }
  if (clock.day > monthLength(clock.month, clock.year)) {
    clock.day = 1;
    clock.month += 1;
    if (clock.month > 12) {
      clock.month = 1;
      clock.year += 1;
    }
  }
  if (clock.day < 1) clock.day = 1;
  if (clock.year > 99) clock.year = 0;
  if (clock.year < 0) clock.year = 99;
  return clock;
}

/**
 * `0x80046D68` - the day number, counting from a 1980 epoch.
 *
 *   80046d98  cmpwi r3,0x50 / blt   ; two-digit year: 0-79 -> 2000s, 80-99 -> 1900s
 *   80046da4  addic r0,r0,0xfffff844 ; subtract 1980
 *   80046dac  lwzx  r3,r4,r3        ; DAY_TABLE[y & 3]   (the leap-cycle offset)
 *   80046db4  srawi r0,r0,0x2       ; y >> 2 complete cycles
 *   80046dbc  mulli r0,r0,0x5b5     ; * 1461
 *   80046db8  lwz   r5,[r5+12]      ; DAY_TABLE[month + 3] (the month start)
 *   80046dd0  beq   cr1,0x80046dd8 ; taken when month < 3 OR the year is not a cycle start
 *   80046dd4  addic r0,r0,0x1       ; so the extra day lands on March-December of a leap year
 *   80046dd8  addc  r3,r0,r3        ; + day
 *
 * `crorc cr1eq,cr1lt,cr0eq` makes CR1.EQ = (month < 3) | !(y & 3 == 0), and `beq` skips the
 * increment on that, leaving the fixup for month >= 3 in a year divisible by four since 1980.
 * Jan 1 1980 is day 1, Mar 1 1980 is day 61, Jan 1 1981 is day 367: the sequence is continuous.
 */
export function dayNumber(clock) {
  const fullYear = clock.year < 0x50 ? clock.year + 2000 : clock.year + 1900;
  const year = fullYear - 1980;
  const cycles = Math.floor(year / 4);
  const cycleIndex = ((year % 4) + 4) % 4;
  const leapFix = clock.month >= 3 && cycleIndex === 0 ? 1 : 0;
  return cycles * 1461 + DAY_TABLE[cycleIndex] + DAY_TABLE[clock.month + 3] + clock.day + leapFix;
}

/**
 * `0x80047194` - the history bookkeeping `0x80046658` ends with.
 *
 *   800471a4  lbz   r0,[r31+0]   ; history[0] == 0 -> return at once (a cleared clock block)
 *   800471b4  bl    0x80046d68   ; today's day number
 *   800471b8  lhz   r11,[r31+12] ; the last day recorded
 *   800471bc  subfc. r8,r11,r3   ; elapsed = today - recorded
 *   800471c0  beq   0x8004728c   ; same day: nothing to do
 *   800471d0  blt   cr1,0x80047204 ; under 364 days: walk the elapsed days
 *   800471f0  sthu  r0,[r4+2]    ; 364 or more (or the clock went back): clear slots 0xE-0x5BA
 *   80047278  sth   r3,[r31+12]  ; record today
 *   80047288  bl    0x800469dc   ; flush block 3 (NVRAM 0x5F8, 0x5C0 bytes) + checksums
 *
 * Each elapsed day zeroes its own 4-byte slot, `((recorded + n) % 364) * 4 + 0xE`, so the ring holds
 * the last 364 days of activity and a day that ages out is wiped. The caller flushes.
 */
export function updateHistory(bus, image) {
  const history = image.history;
  if (history[0] === 0) return { ran: false, day: 0, recorded: 0, elapsed: 0, cleared: 0, wroteNvram: false };

  const day = dayNumber(readClock(bus, image));
  const recorded = (history[HISTORY.dayField] << 8) | history[HISTORY.dayField + 1];
  const elapsed = day - recorded;
  if (elapsed === 0) return { ran: true, day, recorded, elapsed: 0, cleared: 0, wroteNvram: false };

  let cleared = 0;
  if (elapsed < 0 || elapsed >= HISTORY.slots) {
    for (let i = HISTORY.firstSlot; i < HISTORY.endSlot; i += 4) {
      history[i] = 0;
      history[i + 1] = 0;
      history[i + 2] = 0;
      history[i + 3] = 0;
      cleared += 1;
    }
  } else {
    for (let n = 1; n <= elapsed; n += 1) {
      const slot = HISTORY.firstSlot + ((recorded + n) % HISTORY.slots) * 4;
      history[slot] = 0;
      history[slot + 1] = 0;
      history[slot + 2] = 0;
      history[slot + 3] = 0;
      cleared += 1;
    }
  }

  history[HISTORY.dayField] = (day >> 8) & 0xff;
  history[HISTORY.dayField + 1] = day & 0xff;
  return { ran: true, day, recorded, elapsed, cleared, wroteNvram: true };
}

/**
 * `0x800472BC` - validate the clock fields the history block starts with, and clear them when the
 * stored time is nonsense or the clock is not running.
 *
 *   800472e0  lbz r0,[r31+0] ; cmpwi r0,0        ; beq 0x8004732c  -> zero
 *   800472ec  extsb r0,[r31+1] ; cmplwi cr1,r0,0x3b ; beq -> zero
 *   80047304  extsb r0,[r31+2] ; cmplwi r0,0x3b ; bgt cr1 -> zero   (CR1, see below)
 *   80047314  addic r0,r0,0xc ; cmplwi cr1,r0,0x18 ; cror -> zero    (hour + 12 >= 24)
 *   80047320  bl 0x80045f08  ; beq -> keep, else zero
 *
 * The second `bgt cr1` still tests the *previous* compare, so record byte 2 is loaded and compared
 * but never range-checked - that is the ROM's behaviour, kept here rather than "fixed".
 */
export function validateTimeFields(bus, image) {
  const h = image.history;
  const field = (i) => (h[i] << 24) >> 24;

  let valid = field(0) !== 0 && field(1) !== 0x3b && field(1) <= 0x3b && field(3) + 0x0c < 0x18;
  if (valid && clockStopped(bus)) valid = false;

  if (!valid) for (let i = 0; i < 4; i += 1) h[i] = 0;
  return valid;
}

export function unpackSettingsRecord(image) {
  const rec = image.record;
  const g = image.runtime;
  let writes = 0;

  for (const field of SETTINGS_FIELDS) {
    let value = field.signed ? (rec[field.from] << 24) >> 24 : rec[field.from];
    if (field.allowed) {
      if (!field.allowed.includes(value)) value = field.clamp;
    } else if (field.force) {
      if (value !== field.clamp) value = field.clamp;
    } else if ((field.max !== undefined && value > field.max) || (field.min !== undefined && value < field.min)) {
      value = typeof field.clamp === 'function' ? field.clamp(g) : field.clamp;
    }
    if (field.then) value = field.then(value, g);
    g[field.to] = value;
    writes += 1;
  }

  for (const word of SETTINGS_WORDS) {
    const raw = (rec[word.from] << 8) | rec[word.from + 1];
    const value = (raw << 16) >> 16; // lha
    const dest = image[word.into];
    if (word.bytes === 1) {
      dest[word.to] = value & 0xff;
    } else {
      dest[word.to] = (value >> 8) & 0xff;
      dest[word.to + 1] = value & 0xff;
    }
    writes += 1;
  }

  return writes;
}
