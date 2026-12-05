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
routine raises bit 6 of `0x7D010004`, cleared by the `0x80` pulse it writes to `0x7D040020` - both LAN
routines return 0 and the engine uploads 58,980 bytes (2 x 29,490).

**Still short of the target.** With the upload fixed a long run of POST checks that used to fail now
pass (`0x59`, `0x62`-`0x67`, `0x71`-`0x7E`), and the address the boot finally halts from moved from
`0x800A9E70` to `0x800AA0F4`. What still fails is the LAN register self-test at `0x800A8484`: it walks
that fifteen-entry table once per pass, writing `r29 + i` into each address and comparing the
read-back, and the engine's block model still reports mismatches (bits 0-2 of `r31`, i.e. checks
`0x30`-`0x32`), which records error `0x30` and ends the boot at `0x800A9C70`. `probe181` shows the
block's rest state on the machine is not zero - a counter in offset 2, `0x55 0x55` at 6/7, `0xFF` at
3, a `0x04`/`0x08` heartbeat at 0x0B, `0x30` at 1 and `0x01 FC` at 0x1B/0x1C - so the remaining work
is that board's register semantics, which frame sampling cannot pin down. `0x800022B4` is therefore
still not reached.

That gap is the missing board, not the boot code: `probe173` follows the machine's own `PC` and finds
it reaching `0x800022B4` and staying there in the main loop (`PC` alternating `0x800022B4` and
`0x8008A720`, the `bl 0x8008A71C` call at `0x800022B0`), with `LR` left at `0x800022B4`.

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
