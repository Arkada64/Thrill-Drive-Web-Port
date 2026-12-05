# Capturing the 42-iteration loop's registers (one interactive session)

What is needed: `r1`, `r15`, `r30` at `0x8004B4EC`, `0x1A4` bytes at `r30` (42 entries x `0x0A`),
and `0x100` bytes at `r1 + index*0x0A` where `index = lbz 0x17(r15)`.

The automated routes are dead in this binary: `-debugscript` is inert under `-debugger none` and
`-debugger windows`, `-debugger gdbstub` aborts MAME at startup, and `-debugger imgui` (tested last)
needs BGFX, starts the machine stopped, and does not execute breakpoint actions at all - it is not an
alternative to this session, see §52. The windowed debugger works, it just needs a person to type into
it: the breakpoint below is the one break nothing automated can make.

## Syntax notes (checked against the 0.289 debugger docs)

- `printf <format>[,<arg>…]` exists, but the documented specifier set is `%c %d %o %x %s` plus
  width/`0` fill. `%08x` is safe; the `%08X` in MAME's own `bpset` example also works, but lowercase
  is the documented one, so everything below uses `%08x`.
- `b@` is a **prefix operator** with higher precedence than `+`, so `b@r15+0x17` means `(b@r15)+0x17`.
  Parentheses are mandatory: `b@(r15+0x17)`. This is the single most likely way to get a silently
  wrong number instead of an error.
- `dump` writes **text** (hex with an ASCII column). `save` writes **binary**. The binary dumps below
  therefore use `save`.
- Expressions are accepted anywhere a numeric parameter is expected, so `save …,<expression>,<len>` is
  legal; if a build disagrees, the fallback is to paste the numeric address.
- `bpset <address>[,<condition>[,<action>]]` takes an action in braces, e.g. MAME's own example
  `bp 3456:audiocpu,1,{ printf "A0=%08x\n",a0 ; g }`.

## 1. Start MAME with the windowed debugger

From `tools/mame0289`:

    ./mame.exe thrilldgkk -debug -debugger windows -seconds_to_run 600

Two windows open: the game and the debugger. The debugger has a register pane on the left, a
disassembly pane in the middle, and a **console** at the bottom right with a `>` prompt. All commands
below go in that prompt, one per line, then Enter.

## 2. Break at the emitter

    bpset 0x8004b4ec

    go

MAME runs and stops at `0x8004B4EC` (the `lbz r6,0x0040(r29)` in front of the tail lookup). If it
never stops within a minute, the loop is not running this boot — press start in the game window and
`go` again, and note it; that is itself worth reporting.

## 3. Print the registers

    print pc,r1,r15,r30,r23,r27,r16,r18,r29

`print` dumps them as hex in that order, no format string to get wrong. Then the formatted version,
which labels them:

    printf "CAP pc=%08x r1=%08x r15=%08x r30=%08x r23=%08x r27=%08x r16=%08x r18=%08x r29=%08x\n",pc,r1,r15,r30,r23,r27,r16,r18,r29

Then the saved loop index and the address it implies:

    printf "CAP idx=%02x r29chk=%08x\n",b@(r15+0x17),r1+b@(r15+0x17)*0x0a

`r29chk` should equal `r29` from the line above. If it does not, the `stwu` frame assumption in §49
(callee `r1 + 0x40` = caller `r1`) needs revisiting — say so rather than adjusting anything.

## 4. Save the two regions

Binary, straight into the project:

    save tools/mame0289/dumps/loop-table.bin,0x8024a1c0,0x1a4

    save tools/mame0289/dumps/loop-frame.bin,(r1+b@(r15+0x17)*0x0a),0x100

Replace `0x8024a1c0` with the actual `r30` from step 3. If the expression form is rejected, use the
numeric `r1 + idx*0x0A` you printed as `r29chk`:

    save tools/mame0289/dumps/loop-frame.bin,0x80247f20,0x100

If `save` is unavailable, `dump` works too — it writes text and the extension should then be `.txt`:

    dump tools/mame0289/dumps/loop-table.txt,0x8024a1c0,0x1a4,1

## 5. Optionally, a second object

`r30`/`r15` may differ per call. If the first `r30` does not look like a 42-entry table (stride
`0x0A`, `lha` fields at `+0x0C/+0x0E/+0x10`), log every hit instead:

    bpclear 1

    bpset 0x8004b4ec,1,{ printf "CAP2 pc=%08x r15=%08x r30=%08x\n",pc,r15,r30 ; g }

Then stop it with `~` (or the Pause button) and paste the last few `CAP2` lines.

## 6. What to paste back

1. The line from `print pc,r1,r15,r30,r23,r27,r16,r18,r29`, and the `CAP …` line.
2. The `CAP idx=… r29chk=…` line.
3. The output of

       ls -l tools/mame0289/dumps/loop-*

   — or the `CAP2` lines if you took step 5 instead.

## 7. After the capture

    bpclear

    quit

Then the values come back here, the loop at `0x8004B220` gets ported into `port/src/game-list.js`
(table walk -> `r16`, frame byte -> tail), and `verify-frame`, `verify-console` and `compare-frame`
are re-run.

# Capturing the second triple's write schedule (one interactive session)

What is needed: whether the halves at `+0x1E/+0x20/+0x22` are written on every record write - the array
is written every other emulated frame (§66) - or on a slower schedule, and which `pc` does it. §66
settled the cadence from content alone: the second triple does not move between frames 1500 and 1503
while the first doubles twice, then moves for 14 of 128 records by frame 1530 and 75 by 1560. What
content cannot say is whether those words are never stored, or stored with the value they already had.

Why this must be interactive: watchpoint actions do not execute without a debugger console. Under
`-debugger none` and `-debugger windows`, `-debugscript` runs but its actions never fire - measured
twice (README item 7, §66), most recently with a control watchpoint on `0x80250400`, a range the list
pass writes constantly, which logged zero hits. The windowed debugger console is the only route.

## What an answer looks like

Watch record 0's position band as the *record-write beat*, and the angle bands of four records:

* the word at `+0x20` is hit on every record write -> the second triple **is** written on every emit,
  with the previous value; §66's cadence is then a value question, not a write question;
* `+0x20` is hit rarely, or only for some records -> the second triple is on a slower schedule, and the
  addresses say which records and when;
* no hits on any band while the captures differ -> the producer is not a CPU store in this space, which
  is the DMA/side-channel suspect §65 names, and the empty log is the measurement that says so;
* hits whose `pc` is the same for every address and outside program space (the `0xFF000750` signature
  §64 saw from the tap) -> attribution failed; report that, not a writer.

## Syntax notes (0.289 debugger docs)

- `wpset <address>[:<space>],<length>,<type>[,<condition>[,<action>]]`; the range is inclusive,
  `<address>` to `<address>+<length>-1`. `wpset` uses the CPU visible in the debugger and its first
  address space (program), which is what this needs - no `:<space>` suffix.
- In a condition or action, `wpaddr` is the access address, `wpdata` the data written and `wpsize` the
  access width. The action is a command list in braces and must end with `; g`, or the machine halts on
  the first hit.
- `printf` supports `%c %d %o %x` with width and zero fill - `%08x`, lowercase.
- `wplist` lists what is armed, `wpclear` removes everything.

## 1. Start with the windowed debugger and the before/after probe

From `tools/mame0289`:

    ./mame.exe thrilldgkk -debug -debugger windows -seconds_to_run 600 -debuglog -log -autoboot_script probe131.lua

`probe131.lua` captures the array at frames 1500 and 1600 (`dumps/p131-1500-obj.bin`,
`dumps/p131-1600-obj.bin`) and prints a marker every 100 frames plus `done` at 1600. `-debuglog` writes
the console's `printf` output to `debug.log`; `-log` writes `error.log`, where `logerror` would go if the
action used that instead. The machine starts stopped, so the probe's markers begin after step 3.

## 2. Arm the watchpoints

In the debugger console - the `>` prompt at the bottom right of the debugger window - one line each:

    do temp0 = 0
    wpset 0x803e3ff4,0xc,w,temp0<6000,{ temp0++ ; printf "OBJ %08x %08x %08x %08x\n",pc,wpaddr,wpdata,wpsize ; g }
    wpset 0x803e400c,0xc,w,temp0<6000,{ temp0++ ; printf "OBJ %08x %08x %08x %08x\n",pc,wpaddr,wpdata,wpsize ; g }
    wpset 0x803e4048,0xc,w,temp0<6000,{ temp0++ ; printf "OBJ %08x %08x %08x %08x\n",pc,wpaddr,wpdata,wpsize ; g }
    wpset 0x803e4f0c,0xc,w,temp0<6000,{ temp0++ ; printf "OBJ %08x %08x %08x %08x\n",pc,wpaddr,wpdata,wpsize ; g }
    wpset 0x803e5dd0,0xc,w,temp0<6000,{ temp0++ ; printf "OBJ %08x %08x %08x %08x\n",pc,wpaddr,wpdata,wpsize ; g }
    wplist

| # | range | covers | what it is the beat for |
| --- | --- | --- | --- |
| 1 | `0x803E3FF4` + `0x0C` | record 0 `+0x00..+0x0B` | the record-write beat: the position |
| 2 | `0x803E400C` + `0x0C` | record 0 `+0x18..+0x23` | both triples of record 0 |
| 3 | `0x803E4048` + `0x0C` | record 1 `+0x18..+0x23` | both triples |
| 4 | `0x803E4F0C` + `0x0C` | record 64 `+0x18..+0x23` | both triples |
| 5 | `0x803E5DD0` + `0x0C` | record 127 `+0x18..+0x23` | both triples, the record that carries zeros |

Record `r` starts at `0x803E3FF4 + r*0x3C`, so the band is that plus `0x18`. `temp0<6000` caps the log
so one hot write cannot fill the disk; if the cap is reached before frame 1600, raise it and note that.
### If an arm is rejected

Three failures have a known answer. Check them before `go`.

**What success looks like.** `wplist` prints one numbered line per armed watchpoint - five lines, numbered
in the order they were armed, each showing its range and access type, for example
`1: 803e3ff4-803e3fff w`. If it prints `No watchpoints currently installed` instead (or that message "for
CPU ..."), nothing was armed: the `wpset` line above it returned an error, and the two cases below cover
the ones to expect.

**The address is rejected.** A reply like `outside of the global address mask 7fffffff, did you mean
3e3ff4 ?` (README item 8 hit the same thing from Lua) is the mirror, not a bad address. Re-issue all five
with the high bit stripped - `0x003e3ff4`, `0x003e400c`, `0x003e4048`, `0x003e4f0c`, `0x003e5dd0` - and
read `wpaddr` in the log in that form, because a watchpoint prints the address as it holds it.

**`temp0` is not a variable.** If `do temp0 = 0` is rejected, or `temp0<6000` is refused as a condition,
arm the uncapped form with condition `1` instead - the same five commands, one per band:

    wpset 0x803e3ff4,0xc,w,1,{ printf "OBJ %08x %08x %08x %08x\n",pc,wpaddr,wpdata,wpsize ; g }

The log is then unbounded, so shorten `-seconds_to_run`, keep `wpclear` ready, and expect the run to slow
down: every hit enters the debugger. If `do` alone is refused but variables otherwise work, the debugger's
own inline form does the same job:

    temp0 = 0 ; wpset 0x803e400c,0xc,w,temp0<6000,{ temp0++ ; printf "OBJ %08x %08x %08x %08x\n",pc,wpaddr,wpdata,wpsize ; g }


## 3. Run to frame 1600

    go

Let it run until the probe prints `[p131] done` (roughly a minute of wall clock), then pause with the
Pause key in the debugger window. `wplist` again - the five entries should be unchanged.

## 4. What to save

* `debug.log` - the `OBJ` lines, in order.
* `run131.log` - the probe's markers and its two capture lines.
* `dumps/p131-1500-obj.bin` and `dumps/p131-1600-obj.bin`.
* The `wplist` output and anything the console printed while arming.

## 5. Reading the log

An `OBJ` line is `pc wpaddr wpdata wpsize`. `wpaddr` says which word of the band was written:

| offset in the record | address in record 0 | fields |
| --- | --- | --- |
| `+0x18` | `0x803E400C` | `a0`, `a1` - first triple only |
| `+0x1C` | `0x803E4010` | `a2` (first triple) and `b0` (second triple) |
| `+0x20` | `0x803E4014` | `b1`, `b2` - second triple only |

`+0x20` is the discriminator, because it carries nothing but the second triple. Hits there on every
record-write beat mean the second triple is written every emit; hits only now and then mean it is not.
A hit at `+0x1C` with `wpsize=4` writes the tail of the first triple and the head of the second in one
store, so on its own it does not show the second triple was refreshed - only a hit at `+0x20` (or a
2-byte hit at `+0x1E`) does.

To separate a write from a change, compare `wpdata` with the two captures: equal to both means the store
wrote the value already there - a refresh with stale data, which is exactly what a lagging copy looks
like - while differing from the 1500 value means this store is the change §66 saw.

Counts: the position band fires one to three times per record write and the array is written every other
frame, so the 1500-1600 window holds roughly 50 record writes. `+0x20` hit about that often means a
refresh every emit; hit a handful of times means it is not, and the hit addresses are the schedule.

## 6. Cleanup

    wpclear

    quit

## 7. What to paste back

1. The `wplist` output from step 2, and anything the console printed while arming.
2. The first 30 and last 30 `OBJ` lines of `debug.log`, or the whole file if it is under a megabyte.
3. The probe's `[p131] frame=1500 …` and `[p131] frame=1600 …` lines.
4. Whether `+0x20` hits arrived with every position hit, rarely, or not at all.

With that, §66's "slower schedule" either acquires a schedule or is replaced by "written on every emit
with the previous value", and `readObjectRecord`'s comment is corrected to match.
