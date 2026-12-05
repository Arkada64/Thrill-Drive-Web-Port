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

**The flush's count was a core decode bug, and it is fixed.** The engine used to overshoot `r22`
because every record decoded as a back-reference: `ori r17,r3,0xFF00` at `0x80053EC0` loads a constant
into the shift register, and the D-form logicals (`ori`, `oris`, `xori`, `xoris`, `andi.`, `andis.`,
opcodes 24-29) had their two register fields swapped, so the *destination* (`r3`) was written and
`r17` kept its old value. With `r17` stuck at zero every byte pair took the "bit 8 clear" refill
branch, no record ever advanced the stream, and the loop decoded back-references until `r22` stepped
over zero. A static replay of the decoder's own instruction sequence over the dumped stream
(`0x8017F108`, word 0 = `0x4000`) consumes exactly `0x4000` characters in 2071 records over 4141
bytes and lands `r22` on zero, and with the fields in the right order the engine's trace at
`0x80053E7C` matches that replay line for line. The stream never overshot; the core did.

Two more core bugs blocked what came next. The X-form logic, shift and extend ops
(`and`, `andc`, `or`, `orc`, `xor`, `nor`, `nand`, `eqv`, `slw`, `srw`, `sraw`, `srawi`, `cntlzw`,
`extsh`, `extsb`) read their first source from `rA` instead of `rS` and ignored `Rc`, so
`extsb. r3,r6` at `0x80053DC0` never loaded `r6` and never set CR0, and the console formatter looped
writing 585,120 characters. The CR-logical ops also read `bt` as an operand. With those fixed the
console print completes and draws the banner
` ????? NWK-LC SYSTEM Ver.???. .. 0000  KONAMI ALL RIGHTS RESERVED.<CPU-Board>.`

**Where the run stops now.** Past the flush the chain runs the ROM checksums: `probe166` shows
`0x7F000000` holding `713ab01.27p` and `0x7E000000` holding `713a04.16t` and `713a05.14t`
interleaved as 32-bit words, each 16-bit half byte-swapped, and with both modelled all three sums
match the ROM's own expected constants (`0x34B0`, `0xD030`, `0x8CE5`). Then comes the ROM-board check
at `0x800A8A38`. `probe174` measures its status port: byte 1 is the board id `0xFF`, byte 0 is a
free-running nibble that advances once per ~100,831 timebase ticks, and that counter is what lets the
1000-change loop at `0x800A8AF0` finish inside its `0x09896800`-tick budget (1000 changes is ~100.8 M
of the 160.5 M ticks). With the port modelled the five socket flags (`0x20`-`0x28`) pass.

**The LAN upload is measured and modelled.** `0x800000D8` turned out to be an indirect call, not a
store: `0x80053E08` takes `(src, callback)` and hands every expanded byte to the callback. The LAN
path's callback is `0x800A88C0`, which waits for the ready bit of `0x7D050000`, writes the byte
there, and stores error 1 in the expander's cell if a wait passes `0x7D00` ticks. `probe179` counts
**29,490 writes** there for a packet whose header says 29,490 bytes (`0x7332`), so every wait
succeeded, and it measured the port as `0x80` while the upload ran. The ready bit is bit 7: the
routine's `rlwinm r0,r0,28,0xF` plus `mtcrf 0x01` puts the byte's high nibble in CR7 and `blt cr7`
tests its MSB. The boot's own table at `0x8023F330` lists the fifteen addresses it verifies
(`0x7D050000`-`0x7D05001F`, offset 0 expected `0x00` at rest), which matches the idle reading
`probe179` saw. With the block modelled as a register file carrying that transfer flag - set when the
routine raises bit 6 of `0x7D010004`, cleared by the `0x80` pulse it writes to `0x7D040020` - the LAN
routines return 0; how many transfers they make is the fork's business, below.

**The block echoes, and reading it clears the flag.** `probe182` read the port from inside its own
write tap and the 29,490-byte transfer collapsed to **1,681** writes, so a read of `0x7D050000`
consumes the ready bit and the guest's write of the next byte is what arms it again; that is also why
the self-test compares its read-back with `andi. 0x7F`. Modelling the block as a register file that
returns what was written, with the transfer flag only on offset 0, makes the routine's whole code-0
echo loop pass: the engine's former `0x800A857C` mismatches (every echoed address) are gone. `probe181`
gives the rest state the board itself leaves - `0xFF` at offset 3, `0x55 0x55` at 6/7, `0x06` at 9, a
counter at 2 - and `probe183` reads those registers per access during the test.

**The fork's flag is the DSW, and the engine was on the wrong side of it.** `0x800A6B28`, called at
`0x800021A4`, reads sysreg offset 4 - `hornet.cpp`'s `sysreg_r` dispatches 4 to the DSW - inverts bit 7
through `subfic r0,r4,-1` / `rlwinm r4,r0,28,0xF` / `mtcrf 1,r4` / `blt cr7`, and stores the result at
`[r2+4]+0x10` = `0x80250014`. `0x800A725C` turns that byte into the LAN self-test's argument (`cntlzw`
/ `rlwinm r3,r3,27,0x07FFFFFF`), which is non-zero only when the byte is **0**. `probe187` measures
the DSW as `0x3F` at every frame 1-900 and the flag as `0x00` from frame 88 onwards. With `0x3F` stored,
`r28 = 0x400` and the fork at `0x800A9DC8` takes its short path: **one** upload (`[r2+0xD20]` at
`0x800A9DD4`) and no register loop. The engine modelled every other byte of that sysreg window as
`0xF7`, so bit 7 stored `1`, `r28` came out 0 and the run took the long path - two uploads and ~70,000
register writes, the opposite of `probe183`'s measured 29,492. With offset 4 modelled as `0x3F` the
engine uploads **29,490 bytes in a single transfer and never runs the loop**, matching the machine.

**The Timekeeper was one 64 KB window too low.** The boot's game-ID check copies 16 bytes from
`0x7D020000` and sums seven 16-bit words against the complement at `+0xE` (`0x800465F0`,
`0x800466F4`). `probe188` reads those bytes through the CPU space - `47 4B 37 31 33 00 00 00 19 98 4B
2A 41 00 A8 C1`, the NVRAM image's own first 16 bytes - and `hornet.cpp` maps the chip exactly there
(`map(0x7d020000, 0x7d021fff).rw("m48t58")`). The engine's window started at `0x7D010000`, so the copy
read zeros, the sum failed and the boot took the fatal `b .` at `0x800A7020`.

**Port 2 was never released, it is simply not waited on.** `probe189` reads `0x7D000002` through the
CPU space once per frame for 800 frames and gets `0xFF` every time, the value probe162 measured on the
ioport. The boot does not wait there: at `0x800A7098` it ORs the routine's argument (`r31 = 0x10`, from
`0x8000220C`) with the same bit and jumps straight to `0x800A715C`. The engine's forced `0xEF` was worse
than useless for the *second* wait at `0x800A71D8`, which wants that bit **high** (`rlwinm 28` /
`mtcrf 1` puts byte bit 4 on CR7.SO), so the run sat in its 16 ms loop at `0x800A7218`. With the
measured `0xFF` the init runs on: `0x80002214`, the measured return address, at step 173.6 M, then the
2D init `0x8000225C` -> `0x80050A28`.

**Where it stops now: inside the CG init's handshake.** The path up to the 2D init is unchanged and
now runs one step further: `0x8000590C`'s gate passes it on. That gate is `lbz r5,0xB(r5)` on
`*(r2+4)` then `andi. r5,r5,0xC0` (`bne 0x80005990` at `0x8000597C`): when the byte is clear the
routine returns 1 at `0x80005984` without running the CG init at all, which is what failed the assert
before this work. `probe194` measures the byte at **`0xC0`** on the machine (`p4 = 0x80250004`), so the
CG init does run, and the engine now holds `0xC0` there too and enters `0x80005990`.

The `0x800062D0` that follows clears and uploads `0x8000` halfwords into CG shared RAM (`probe193`
reads `+0x10 = 0x000306F9`, `+0x18 = 0x78000000` in the block at `0x8025030C` on the machine; the
engine's block was all zero before this work), then hands over to the `0x80004590` exchange with
`arg2 = 0x7F`; a first attempt returning `>= 0x10000000` at `0x80006434` takes the error epilogue at
`0x800064DC`, which is where the engine stops.

**The exchange, measured over the whole run.**
`probe195` taps lane 0, lane 3 and the shadow separately across the init; `probe196` keeps the lane taps
to frame 3000 - well past the main loop at 597, so no truncated window can explain the result - and
counts every hit per lane and per PC. Over all 3000 frames the register takes **7 writes in total, all
to lane 0** (`80006970`, `8000699C`, `80006794`, `80054230` and the watchdog routine's PCs), all at
frames 213-215, and **none** to lane 1, lane 2 or lane 3. So the host performs neither the loader's
`sth` at `0x800063D4`/`0x800063E8` nor the handshake's `stb` at `0x80004614`: those stores exist in the
image but never run, which is why no ack can be inferred from them. (An earlier revision of
`engine/bus.js` did exactly that and has been reverted to a plain lane-3 latch.) Lane 3 is the board's:
it keeps changing with no write to it, `0x82`/`0xEC` at the init and then `0x00`->`0x80`->`0x00` every
~2 frames from frame 591 (`probe196` logs each step).

**The shadow byte at `0x80250330` stays unobserved, not unwritten.** RAM taps do not fire on this board
- `probe193`'s read tap on that same byte missed while its value changed - so the shadow tap in probes
195/196 shows nothing either way. What the write taps do establish is narrow and sufficient: the lane 0
and lane 3 stores listed above are absent from the whole run.

With that heuristic gone the failure is a single value, and it is measurable. `0x800062D0` seeds the
shadow from lane 3 (`and r4,r4,0x80` at `0x800062FC`), and `0x80004590` then compares lane 3 with the
toggled shadow, so passing needs lane 3 to read as the **complement** of what seeded the shadow. The
machine's lane 3 is `0x82` at frame 488 (bit 7 set) and `0x00` by frame 492, which seeds a shadow of
`0x80` and makes the comparison pass; the engine reads its own latch, which is the measured rest value
`0x00`, so its shadow is `0x00`, the comparison returns `0x18000000`, and `0x800062D0` leaves through
the error epilogue at `0x800064DC` - the run reaches `0x800064DC` with `lr = 0x80006430` and stops
there. Everything before that matches: the engine's own dump at `0x80006314` reads `+0x10 = 0x000306F9`
and `+0x18 = 0x78000000` in the block at `0x8025030C`, exactly `probe193`'s machine values.

`0x800022B4` is therefore **not** reached, and what is missing is precisely the CG board's DSP byte:
nothing the host writes in 3000 frames puts a value in lane 3 - the whole run's comm traffic is those
seven lane-0 bytes at frames 213-215 - and the `0x82`/`0xEC`/`0x80`/`0x00` sequence, about one value
per frame, is generated inside the board. Modelling it from the frame samples
would mean inventing that timing, so the engine leaves the DSP side unmodelled and stops here.

That target is measured, not assumed: `probe173` follows the machine's own `PC` and finds it reaching
`0x800022B4` and staying there in the main loop (`PC` alternating `0x800022B4` and `0x8008A720`, the
`bl 0x8008A71C` call at `0x800022B0`), with `LR` left at `0x800022B4`.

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
