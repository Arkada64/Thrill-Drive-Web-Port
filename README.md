# Thrill Drive — web port

A from-scratch web port of Konami's *Thrill Drive* (1998, `thrilldgkk`), built by reverse-engineering
the cabinet's own PowerPC 403 code instead of emulating the board.

**No ROMs are in this repository.** It contains only code, analysis and measurement scripts. To run
anything you need your own copy of the ROM set and MAME; nothing here ships, links or downloads game
data.

## What exists

| Path | What it is |
|---|---|
| `port/` | The reimplementation: the 2D layer (`k037122`), the K001604 tile/sprite RAM, the boot state, Timekeeper NVRAM, CG board, analog inputs, the frame's display-list records. Zero dependencies, ES modules. |
| `engine/` | The PowerPC 403 integer core, the bus with the three boot stubs, and the runner that executes the game's own code. |
| `tools/` | The checks (`verify-frame.mjs`, `verify-console.mjs`, `compare-frame.mjs`), the analysis notes (`ghidra/boot-handshake.md`), and the MAME probes that produced every number. |

## Where it is

**Verified.** The port's 2D renderer reproduces MAME's own frame at frame 420 with **0 differing
pixels** (`node tools/compare-frame.mjs`), and the boot console and its RTC line match
(`verify-frame`, `verify-console`). Those checks need a MAME dump of the frame, which is why the
fixtures are not committed.

**Working.** `engine/` executes the game's PowerPC code. It reproduces the measured boot stall:

```
$ node engine/m0.mjs
[m0] mode stall: entry 0x800a7130 -> target 0x8000aa10
[m0] port 2 = 0xFF (bit 4 set: MAME's own value, probe162)
[m0] step 31 pc=0x8000aa10  udelay loop branch (the measured stall, probe18)
[m0] pc=0x8000aa10  lr=0x8000aa28  r1=0x803ffec0
[m0] REACHED 0x8000aa10
```

`r1` lands on the exact frame `probe25` measured inside the delay loop, so the stack is the
machine's, not constructed. `node engine/m0.mjs --ready` releases the poll at `0x800A715C`.

**Not working yet.** The full boot chain to the main loop at `0x800022B4`.

`probe163` now measures the init's entry state from MAME (a fetch tap on `0x80002184`):
`cr=48000F21 lr=80000820 r1=803FFFC0 r2=80247AA4 r6=80000004 r7=00000040`, every other GPR zero.
Those numbers agree with `probe25`'s stack read — `0x803FFFC0` minus the init's `0x40` frame minus the
poll routine's `0x70` frame is `0x803FFF10`, the frame the machine had at the poll.

Driven from that measured state the chain passes the CG delay loop at `0x80006970` (its `0x61A800`
tick wait is the ROM's own constant) and runs the init's memory test.

**The filler's count was a core bug, and it is fixed.** The run used to end inside the pattern filler
at `0x80004B80` with a count of `0x80002624` — a code address. A log of every call into the filler
named the caller: `0x80002674`, which passes `r29`, and `r29` is `0x8000` (`lis 0x10000` /
`addic -0x8000` at `0x800025C0`). The register was being restored from the wrong place: `lmw` and
`stmw` in `engine/ppc403.js` ignored their displacement, so `lmw r27,-0x14(r1)` read from `r1` and
picked up `r29` from the caller's LR slot, which held `0x80002624`. With `EXTS(D)` applied, the same
call arrives with `r4 = 0x8000` and the filler completes.

With that fixed the chain runs the whole boot memory test — the fills over the tile, char and CG RAM,
both XOR patterns (`r6 = 0` and `r6 = 0xFFFFFFFF`), each with the count its own call site loads — then
the console print, and reaches the console flush at `0x80053E08`.

**Not working yet: that flush.** It decodes a run-length stream at `0x8017F108` (word 0 = `0x4000`
output characters) into char RAM, and the engine enters it exactly once and never leaves: `r22` counts
down once per decoded character but several characters are emitted per record, so it steps over zero
(`0x4000` -> `0x316A` -> `0xFFFFC8DA`) and the `cmpi r22,0` / `bne` pair never releases. `probe165`
measures that MAME enters the same routine with the same operands (`lr=800539D8 r3=8017F108
count=00004000`), so the machine does terminate it and the engine's decode still differs somewhere in
`0x80053EF4`-`0x80053F70`. The source bytes are unchanged in RAM (`M0_RAMDIFF`), so the difference is
in the decode rather than in the data. `0x800022B4` is therefore still not reached.

**A correction the engine produced.** `boot-handshake.md` §2 says the 2D-ready poll tests bit 3 of
`0x7D000002`. The instruction's own rotate and mask put **bit 4** on `CR7.SO`, and `probe162`
measured that byte at `0xFF` on every sampled frame from 1 to 700, so bit 3 cannot be the release
condition. The document has not been corrected yet.

## Verifying

```sh
node tools/verify-frame.mjs      # FRAME PATH MATCH
node tools/verify-console.mjs    # MATCH
node tools/compare-frame.mjs     # 0 differing pixels
node engine/m0.mjs               # REACHED 0x8000aa10
```

The first three compare the port against dumps taken from a running cabinet, so they need
`tools/mame0289/dumps/` and `tools/fixtures/` regenerated with the probes in `tools/mame0289/`
(see `tools/mame0289/README.md`). The engine run needs `tools/mame0289/dumps/ram.bin`.

## Method

Every claim in `tools/ghidra/boot-handshake.md` names the probe or static check that produced it,
and states where a step is inference rather than measurement. Where a MAME instrument turned out not
to work in this build — the Lua write taps, watchpoint actions and breakpoints are all inert — that
is recorded as well, so the same dead ends are not walked twice.

## Status

Work in progress, developed in the open so progress and dead ends are both visible. The goal is a
playable port with an *original* mode that matches the machine and an *enhanced* mode with more
traffic cars and an AI that races and makes mistakes.
