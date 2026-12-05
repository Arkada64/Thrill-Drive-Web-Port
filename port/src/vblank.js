/**
 * The vblank source: how often the machine's frame boundary comes round, and the clock that hands
 * the frame path its EXT0 deliveries.
 *
 * The period is measured, and so is the fact that it changes once during boot. `probe99` sampled
 * `manager.machine.time` on every frame from 560 to 700 and the stamps are exactly 17,120 us apart,
 * 140 frames in a row:
 *
 *   [p99] f=560 secs=9 atto=642091000000000000
 *   [p99] f=570 secs=9 atto=813291000000000000     ; +0.171200 s per 10 frames
 *   ...
 *   [p99] f=700 secs=12 atto=38891000000000000     ; 140 frames, 2.396800 s
 *
 * Every one of those frames is after the switch `probe133` pinned down: sampling each frame from 505,
 * frames 505-513 are 17,227 us apart and frame 513 -> 514 is the first 17,120 us interval, so the
 * screen is reconfigured during frame 513. Before it the machine runs on `hornet.cpp`'s static
 * `set_raw(64 MHz/4, 644, 41, 553, 428, 27, 411)` - 644 x 428 = 275,632 clocks at 16 MHz, 17.227 ms.
 * The caller is `voodoo_1_device::reg_video_w` -> `recompute_video_timing()` (voodoo.cpp), which on
 * any write leaving hSync, vSync, backPorch and videoDimensions all non-zero picks the standard
 * monitor rate nearest the current period - 15.75, 25 or 31.5 kHz - and configures the screen with
 * `htotal`, `vtotal` and `1/rate * vtotal`. MAME's own log for this cabinet (`-log`, error.log):
 *
 *   [:voodoo0] hSync=39-603, bp=42, vis=512  vSync=6-422, bp=27, vis=384
 *   [:voodoo0] Horiz: 42-553 (644 total)  Vert: 27-410 (428 total) -- Medium resolution, 58.411215 Hz
 *
 * So from frame 514 the screen is 644 x 428 at 25,000 Hz: 428 / 25,000 = 17,120 us exactly, and
 * 25,000 / 428 = 58.4112... Hz, which is the logged figure. The microsecond count is what a frame
 * carries, and at 16 MHz it is 273,920 clocks - but that is not this machine's line count: 16 MHz / 644
 * is 24.845 kHz. `(640 * 428) / 16 MHz` used to be the derivation here and it agreed only because
 * 16 MHz / 640 is exactly 25 kHz, an arithmetic coincidence with the medium-resolution rate MAME
 * selects. The period is unchanged by the correction, which is why no check moved.
 *
 * One EXT0 per frame is measured too, not assumed: `probe99` reads the frame counter at `global+0x30`
 * and it advances exactly once per frame (f600 = 9, f610 = 19, ... f700 = 109), and §16 measured
 * EXISR holding `0x10` and nothing else. So "a frame" and "one delivery of `0x8000202C`" are the same
 * event on this cabinet.
 */

/**
 * The screen as the Voodoo programs it: `hornet.cpp`'s `set_raw` and the Voodoo's own video registers
 * agree on 644 lines and 428 rows. The visible area stays 512 x 384 across the switch (probe134: the
 * Lua `screen.width`/`screen.height` properties read 512 and 384 either side of frame 514).
 */
export const VOODOO_SCREEN = Object.freeze({
  htotal: 644,
  lineHz: 25_000,
  hbend: 41,
  hbstart: 553,
  vtotal: 428,
  vbend: 27,
  vbstart: 411,
  visibleWidth: 553 - 41,
  visibleHeight: 411 - 27,
});

/** 428: the rows the 25 kHz medium-resolution rate is multiplied by. */
export const LINES_PER_FRAME = VOODOO_SCREEN.vtotal;

/** 17,120: exact, because 428 / 25,000 divides to whole microseconds. */
export const FRAME_MICROSECONDS = (LINES_PER_FRAME * 1_000_000) / VOODOO_SCREEN.lineHz;

/** 58.4112...: `lineHz / LINES_PER_FRAME`, MAME's logged 58.411215 Hz. */
export const FRAME_HZ = VOODOO_SCREEN.lineHz / LINES_PER_FRAME;

/** 17,120,000,000: the period in nanoseconds, for callers that count in ns. */
export const FRAME_NANOSECONDS = FRAME_MICROSECONDS * 1_000;

/** 16,000,000: the Voodoo's pixel clock, `64_MHz_XTAL / 4` in `hornet.cpp`. */
export const PIXEL_CLOCK_HZ = 16_000_000;

/**
 * 273,920: the pixel-clock ticks one frame spans, `17,120 us * 16 MHz`. Deliberately not
 * `htotal * vtotal`, which is 644 x 428 = 275,632: the period comes from the 25 kHz line rate and
 * the clock count follows from it, not the other way round (see the note above).
 */
export const CLOCKS_PER_FRAME = (FRAME_MICROSECONDS * PIXEL_CLOCK_HZ) / 1_000_000;

/**
 * The vblank clock. Integer microseconds only, so a long run cannot drift: the period divides
 * exactly, and `advance` carries no fractional remainder because there is none.
 *
 *   const clock = createVblankClock();   // next vblank at 17,120 us
 *   advanceClock(clock, 17_119)          // -> []            (not yet)
 *   advanceClock(clock, 1)               // -> [{ frame: 1, atUs: 17_120 }]
 */
export function createVblankClock(options = {}) {
  const periodUs = options.periodUs ?? FRAME_MICROSECONDS;
  const startUs = options.startUs ?? 0;
  return {
    periodUs,
    nowUs: startUs,
    nextVblankUs: startUs + periodUs,
    frame: 0,
    delivered: 0,
  };
}

/**
 * Move time forward by `us` and return the vblanks that fell inside it, each with the instant it
 * happened. A long step can produce several, which is what keeps the cadence the model's rather
 * than the caller's: asking for 50 ms delivers the two or three frames that were due in it.
 */
export function advanceClock(clock, us) {
  const target = clock.nowUs + us;
  const frames = [];
  while (clock.nextVblankUs <= target) {
    clock.frame += 1;
    frames.push({ frame: clock.frame, atUs: clock.nextVblankUs });
    clock.nextVblankUs += clock.periodUs;
  }
  clock.nowUs = target;
  clock.delivered += frames.length;
  return frames;
}
