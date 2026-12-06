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
fixtures are not committed. The probes' own output is not committed either: a `run*.log` name in the
notes (`run78.log`, `run126.log`, ...) cites a file that stays on the machine that ran MAME.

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

**Working.** The full boot chain to the main loop at `0x800022B4`, and the loop itself with the board's
per-frame interrupt (`M0_AFTER=<n>`, see *Running the main loop* below). The guest's CG send after
entering it completes, since the mailbox answer is now the ported SHARC end handler's byte, so the frame
handler commits a list every frame and the ported walk consumes it: 113 walks, 600 records, 79 tile
records, 98,368 pixels and 50 blit records carrying 16,536 payload words (*The mailbox byte is now the
SHARC's own* below). No walk aborts any more; a full frame walk is 4 records. The 2D init's own list now
walks to its index-0 terminator - 30 records, ending at `0x40005C` - where it used to stop at record
`0x8` (*§70.8* in `tools/ghidra/boot-handshake.md`). The display script is installed too: the 2D
init's setup enters `0x8007EB4C` with id 7, so the block at `0x803E5E2C` holds `base 0x80209ED8`, the
script's ten records run, and the opcode-9 arm hands set 26 (`0x80208D20`) to the streamer - which then
chains on to set 7 and leaves `[CH+0xF4] = 0x80207E74` (*§70.9*). Earlier revisions of this paragraph
said the block was empty; that was `m0.mjs` dereferencing `0x803E5E2C` (the block's own address, whose
first halfwords are the idle state pair) instead of reading it, and it printed zeros either way.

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

**Where it stops now: the main loop, with every committed list walked whole.** The run stops nowhere:
it reaches `0x800022B4`, the frame handler commits a list every frame, and each of those 113 lists is
consumed to its index-0 terminator - no index in any of them is unported - with the tile records
reaching the VRAM model. What it has still never produced is a pixel: the channel-6 blit records are
counted, not moved (`boot-handshake.md` §70.10). The path up to the 2D init is unchanged and now runs
through the whole CG init: `0x8000590C`'s gate is
`lbz r5,0xB(r5)` on `*(r2+4)` then `andi. r5,r5,0xC0` (`bne 0x80005990` at `0x8000597C`), and
`probe194` measures that byte at **`0xC0`** on the machine (`p4 = 0x80250004`), so the CG init runs.
`0x800062D0` then clears and uploads `0x8000` halfwords into CG shared RAM (`probe193` reads
`+0x10 = 0x000306F9`, `+0x18 = 0x78000000` in the block at `0x8025030C` on the machine), the
`0x80004590` exchange runs with `arg2 = 0x7F`, the self-test returns 0, and the boot reaches the main
loop at `0x800022B4` - 335,311,086 steps and 219 interrupts.

**The mailbox byte is now the SHARC's own.** The application-era answer is what the ported end handler
(`0x200AA`-`0x200D5`, `SharcApp.endHandler`) posts - bit 6 set then cleared, bit 7 toggled at each
walk end - with its parity seeded to the tag's bit 7 when the loader hands over. That keeps the
compare at `0x8000208C` zero, so the frame handler falls through to `0x80009050` and commits a list
every frame (the fourth hit's `lr` is `0x80002094`), and the walk at `0x8000907C` runs it:
`M0_MAX=800000000 M0_AFTER=120000000 node engine/m0.mjs --init` now reports `113 walk(s), 600 records,
79 tile records, 98368 pixels, 50 blit records / 16536 payload words`: the guest commits a list every
frame, the walk consumes it and the tile records reach the VRAM model. Getting there took two fixes. Records 4-7 came from the dispatch table
`probe231` dumped and from the handler code itself (`boot-handshake.md` §70.6), so the init's chain
`3 -> 5 -> 4 -> 6 -> 7` is walked (`-32`/`-32668` for record 4, the `0000 0000 7fff` triple for record
6). The second was the double walk: a bank-flip write walked the other half a second time and its end
handler toggled the SHARC's `ustat1` without the host receiving the byte, which desynchronised the
mailbox and left the guest spinning in the frame writer's agreement loop (`§70.7`). Walks and commits
are now 1:1 and no commit starts with the byte and the tag out of step. The display script is installed
and run: the setup enters `0x8007EB4C` with id 7, so the block at `0x803E5E2C` holds `base 0x80209ED8`,
its ten records run, and the arm routine at `0x8007E2CC` stores `0x80208D20` for set 26, which the
streamer walks and then chains to set 7 (`0x80207E74`). The "empty block" this paragraph used to report
was `m0.mjs` dereferencing the block's own address rather than reading it (`§70.9`). The 2D init's list
is walked whole (records `0x08`, `0x09`, `0x37`-`0x41`, `0x4E`, `0x4F` came from the same
dispatch table, `§70.8`): 30 dispatches, ending at `0x40005C`. The frame lists walk to their terminator
too, now that `0x5F`/`0x60` and the channel-6 blits `0x61`/`0x62` are ported (`§70.10`): 102 of the 112
frame walks are the 4-record prefix plus a blit, the largest is 83 records (the prefix plus the 79 the
display script's streamer emits), and the channel-6 transfer itself is counted rather than modelled - so
its blit-window stores are dropped, and with them `0x61`'s `DM(0x40) = I1`, because `I1` is a pointer the
port does not fetch (`§70.10` lists every store made and every one dropped).

**The exchange, measured over the whole run.**
`probe195` taps lane 0, lane 3 and the shadow separately across the init; `probe196` keeps the lane taps
to frame 3000 - well past the main loop at 597, so no truncated window can explain the result - and
counts every hit per lane and per PC. Over all 3000 frames the register takes **7 writes in total, all
to lane 0** (`80006970`, `8000699C`, `80006794`, `80054230` and the watchdog routine's PCs), all at
frames 213-215, and **none** to lane 1, lane 2 or lane 3. What the taps caught is the boot's 16-bit
stores into the low half of the dword; they do not report a byte store into lane 3, and that is not
evidence that none happens - the CG program at `0x20086` cannot finish an exchange without the host's
byte (below), so a sub-dword store into this lane is simply invisible to the taps, exactly as the RAM
taps are. Lane 3's *value* is not the host's: `probe198` shows it is the CG program's own byte, `0x82`
at frame 488 and `0xEC`/`0x80`/`0x00` after, while the DSP is executing.

**The shadow byte at `0x80250330` stays unobserved, not unwritten.** RAM taps do not fire on this board
- `probe193`'s read tap on that same byte missed while its value changed - so the shadow tap in probes
195/196 shows nothing either way.

**Lane 3 is a mailbox, and its other side is read out of the board's program.** konppc's PPC read is
`cgboard_dsp_comm_r_ppc` = `m_dsp_comm_sharc[id][offset] | (m_dsp_state[id] << 16)`: byte 1 is the
DSP's state (`0x80` at rest, `probe197`), byte 3 the DSP's own byte, written only by `dsp_comm_sharc_w`
from the SHARC's map, and the host's byte goes the other way (`dsp_comm_sharc_w`'s counterpart
`cgboard_dsp_comm_w_ppc` stores bits 0-7 into `m_dsp_comm_ppc[offset]`, which `dsp_comm_sharc_r`
returns). `probe198` dates the two sides: at frames 480-487 the SHARC is still in its boot ROM
(`dspPC 0x20004`, `mode1 0`, `imask 0x0003`) and byte 3 is `0x00`; at **frame 488** the DSP is executing
(`dspPC 0x2008F`, `mode1 0x1000`, `imask 0x0183`), byte 3 becomes `0x82` in that same frame, and from
frame 490 it idles at `0x2003C` while byte 3 alternates `0x80`/`0x00`.

`probe199` dumps program RAM word by word at that frame, and the code driving byte 3 is `0x20086`-
`0x20095`:

```
20086  R1 = DM(0x00, I0)                     ; the host's byte
20087  R1 = R1 AND R14
2008a  R1 = BTGL R1 BY 7                     ; invert bit 7
2008c  LCNTR = 0x0080, DO (0x20095) UNTIL LCE
2008d  R3 = BTGL R3 BY 7,  DM(I0, M0) = R1   ; the DSP's answer
2008e  R2 = BTGL R2 BY 7,  R0 = DM(I0, M0)   ; read the host's answer back
20090  COMP(R3, R0)
20091  IF NE, JUMP (0x0002008F)               ; wait for the host to echo the toggle
```

so the byte the host reads is the host's own, with bit 7 inverted, and the loop runs 0x80 exchanges. It
is the mirror of the PowerPC's `0x80004590`, which toggles bit 7 of its shadow and waits for the byte to
come back toggled - which is why `0x80006310` writes the shadow into lane 3 first.

**The host half, from its own code.** `0x80004590` is now read instruction by instruction (it is in
`dumps/ram.bin`): it toggles its shadow byte, then at `0x8000460C`-`0x80004628` it builds `shadow|arg2`,
stores that into lane 3, and compares the byte it read *before* the store with `(shadow^0x80)|arg1`. Its
caller `0x8000642C` walks `arg1` up by one per call (`r29`, from 1) and `arg2` down (from `0x7E`), so
every call must come back matching, which fixes the required byte sequence exactly: with the shadow
seeded to `0x80`, the caller needs `0x00`, then `0x81`, `0x02`, `0x83`, ... - bit 7 inverted from the
host's own byte and the low bits counting exchanges.

**The DSP's rule and sequence.** `probe200` reads the SHARC's registers at the init and finds
`R14 = 0x80`, and the entry is set up at `0x2007D`-`0x20086` (`M0 = 0` so `DM(I0, M0)` *is* the mailbox,
`I0 = 0x03400000`, `R1 = host & R14` then `BTGL R1 BY 7`). The DO loop stores `R1` at `0x2008D`
*before* `R1 = R1 XOR R14` (`0x20093`) and `R1 = R1 + 1` (`0x20094`), so one entry stores
`0x00, 0x81, 0x02, 0x83, ...` - the low 7 bits are the iteration index and bit 7 its parity - and
`LCNTR = 0x80` ends the entry at `0x20095`. `engine/bus.js` implements that sequence, the one the
caller at `0x8000642C` asks for as it walks `arg1` up, and the engine's trace reproduces it exactly.

**What the two post-loop calls return: the DSP's own checksum.** The loop is the last thing that entry
does. When its `LCNTR = 0x80` is spent the program falls through to `0x20096`, which loads
`I15 = 0x20000` and `LCNTR = 0x380, DO (0x200A1)` and sums 0x380 program words - six bytes each, via
`PX = PM(I15, M9)`, `PX2` shifted down one byte at a time and the two bytes of `PX1` - into `R8`, which
the entry cleared at `0x20086`. It then sends the sum's two halves to the host through the sender at
`0x20046`: `R12 = FEXT R8 BY 0:7` (bits 0-6), then `R12 = FEXT R8 BY 7:7` (bits 7-13). The sender ORs
its toggled `USTAT1` bit into the byte and waits for the host's echo. That bit is not decoration:
`0x80004590` tests it at `0x800045F4`-`0x80004608` *before* the packing at `0x800064AC` masks it off. So
`0x8000646C` and `0x800064A0` receive that checksum, and `0x800064AC` packs the two returns back
as `(b2 & 0x7F) << 7 | (b1 & 0x7F)`: the DSP's bits 0-6 and 7-13 rejoin as one 14-bit value, to be
compared with `r23 & 0x3FFF` at `0x800064B8`. The handshake's own compare at `0x80004624` cannot succeed
on these two calls - `arg1 = 0` makes it demand a byte equal to the shadow - so `0x80004590` returns the
byte with `0x10000000` OR'd in, and only the low 7 bits are used, which is why a mismatch flag does not
stop the reads from carrying the sum.

**The two sides add the same bytes, and `probe204` measures it.** The host's `r23` is a sum of 0x1500
halfwords of the block at `0x78000000` (`0x80006390`), and the block holds one program byte per halfword -
`probe202` shows it zero through frames 487-532 and filled at frame 533, after `0x80002A44` re-downloads
the program. `probe204` then reads the SHARC's own `R8` at frame 525 and after: **`0x0002FCC9`**, the same
value the host's loop produces, with `I15` walking `0x20282` -> `0x2028C` in the checksum window. So the
DSP's checksum and the host's block sum agree, and for `r23 = 0x2FCC9` the two bytes are `0x49` and
`0x79` (`0x3CC9` assembled). `engine/bus.js` computes them from its own block (`cgBlockSum`, a real sum of
the 0x1500 halfwords the host adds) instead of holding constants, and reads `0x49` then `0xF9` in answer to the two exchanges the guest's
own byte sequence asks for - the same two seven-bit fields, the second carrying the handshake bit 7 the
wait checks (below). The `probe199` dump sums to `0x2FD49`, `0x80` higher, only because
it was taken at frame 490 - before that re-download - and its word at `0x20319` carries the `0x80` the
interrupt handler at `0x200AC` stores there.

**Both post-loop calls reach the compare, and it passes; the six waits were bit 7.** `0x80004590`
toggles its shadow once per call (`0x800045B8`/`0x800045C4`) and then spins at `0x800045D0`-`0x80004608`
until `(shadow ^ byte)` bit 7 is clear - a level check on the whole mailbox byte, made before the packing
at `0x800064AC` masks that bit off. The sender's toggled `USTAT1` bit is what supplies it, and it
alternates with the shadow, so leaving it clear left the first call matching (its shadow reaches `0x00`)
and the second call spinning through all six waits to `0x20000000`, which `0x800064A4`'s `bge` treats as
the error path. `engine/bus.js` now follows the guest's own shadow, which every loop exchange writes in its byte
(`0x80004614` stores `shadow | arg2`): `0x80004590` toggles that shadow at `0x800045B8` before the read it
compares, so the byte it reads back has to carry the *next* shadow, while a command's caller toggles the
channel's tag at `0x80006248` before sending and `0x8000466C` reads afterwards, so the status carries
that tag as its bit 7 - the command byte itself has no tag in it. That is
why the engine reads `0x49` and then `0xF9`: the same data fields (`0x49`, `0x79`), the second with its
handshake bit set. The trace shows one wait per call, `0x800064AC` assembling `0x3CC9`, and the
`beq` at `0x800064B8` taken with `r3 = 0x3CC9 = r23 & 0x3FFF`, so `0x800062D0` returns 0 there.

Which of those three answers the DSP gives is decided by the exchange the guest is making, not by how
many writes came before, so a second CG init behaves like the first: a write whose low seven bits are 0
(the seed at `0x80006310`, the byte the routine read back) enters the loop, `arg2` walking `0x7F` down to
`0` gives the iteration index `0x80 - arg2`, the write with `arg2 = 0` and the one after it are the two
checksum bytes, and any other write is a command answered from the app-era status (§70.4). `engine/bus.js`
stores each answer at the write and tracks the `arg2` the loop needs next, so a run that does not continue
the guest's countown leaves the loop rather than being taken for an iteration, and the phases never depend
on a running total.

Past the compare the run is out of the mailbox and into the rest of the CG bring-up (`0x80005990`):
`0x800059C4` runs `0x80002A44` - the program re-download `probe202` sees fill the block at frame 533 -
and then `0x80003E34`, the board's parameter self-test. That test writes a 32-bit address and value into
the block at `0x78000000` and reads the answer back through `0x8000614C`/`0x800061EC`, which hand a
command to lane 3 (`0x0F` to write, `0x0E` to read) and then wait on `0x8000466C`. Disassembled, its
checks are: write `0` to `0x03500000` (`0x80003F34`), read `0x03500000` and require `0x0001121A`
(`0x80003F60`-`0x80003F6C`), read `0x03500002` and require `0x0400` after `rlwinm r0,r0,16`
(`0x80003F94`-`0x80003F9C`), write `0xFFFFFFFF` to `0x03500004` and require `(read & 0xFFFFFFF0) ==
`0xFF000000` (`0x80003FA4`-`0x80003FEC`), then a loop writing `r28 << 24` to `0x03500004` and `r28` to
`0x0350000F` (`0x8000403C`), checking every read-back, with error codes 1-5. The mailbox side of that is
now modelled:
`0x8000466C` needs `byte & 0x7F == 0` after the matching bit 7, so once the loop has left `0x20086` and
sent its checksum, `engine/bus.js` answers a command with the byte the SHARC's own end handler posts
(§70.5) - `0x00`/`0x80`, bit 7 toggled once per event, the shape `probe197` measured on the board -
instead of continuing the exchange index. The wait's `& 0x7F == 0` is then met, the self-test passes, and the boot reaches the
main loop at `0x800022B4`. The window itself is modelled too, from `probe205`-`probe210`:
`engine/bus.js` holds a 0x100-word array based at `0x03500000`, seeded with the two words the first two
checks read and nothing else; a `0x0E` read copies the addressed word into the block (`w & 0xFFFF` to
`0x78000004`, `w >>> 16` to `0x78000006`, the halves `0x800061EC` packs its answer from at `0x800062A4`),
and a `0x0F` write stores one byte - the lane its address selects (`addr & 3`), taken from the same lane of
the value. That last rule is what the measured read-backs show: at frame 500 the test's loop has written
`r28 << 24` to `0x03500004` and `r28` to `0x0350000F` with `r28 = 0xE2`, and the window reads `0xE2000000` at
the first address and `0x000000E2` at the second. It also explains the first check's write of `0` to
`0x03500000`: the lane it writes is the word's top byte, which is already `0`, so the word still reads
`0x0001121A` without any write protection. With that the self-test returns 0 - `0x80003E34` reaches its
`blr` at `0x800040C0` with `r3 = 0`, after the 0x100-step pattern loop - and the run gets one step further.

The upload `0x800038CC` performs is called from `0x80005A40`, and the fourth of its five descriptor groups
hands `0x12480084`, `0x8000183F`, `0x6C400340`, `0` to the table runner at `0x80002F30`, where the top nibble
of each word is the opcode. Opcode 8 runs `0x80002DF4`, which writes `0` to parameter address `0x02480048`
and then polls the word at `0x02480000` two hundred times before returning `0x20000000`; the runner ORs in
the descriptor's index (`or r3,r3,r24` at `0x80003024`), so a failure is `0x20000001`, and `0x80005A44` turns
any nonzero into 7 and `0x8000A998` takes its fatal path. The poll wants bits 8-11 of the status word set
(`mtcrf 0x04` puts them in CR5 and `0x80002E50` branches back to the wait while they are zero) for more than
a hundred consecutive reads.

That status word is measured (`probe211`): `0x02480000` reads `0x0FFFF03F` at every frame boundary from
before frame 30 through the init, and `0x0FFFF03F`/`0x0FFFF43F` from frame 593 on, so bit 10 (`0x400`) is
the only bit that moves and `0x02480048` stays `0`. Both sides' code says what the bit is. The DSP's own
program, dumped as 48-bit words by `probe215`, loads `0x0FFFF3BF` and `0x0FFFF03F` at `0x200EE`/`0x200EF` and
loops at `0x200F1`-`0x20109` until `(DM(0x02480000) & 0x0FFFF3BF) == 0x0FFFF03F` - the same bit, waiting for
it to be clear again before it serves the block. So the host's `0x0F` write to the command register
`0x02480048` is what raises it, and `engine/bus.js` now does exactly that: the window holds the measured
`0x0FFFF03F` and that write ORs in `0x400`. The clear side is the DSP's and is not modelled, so the engine's
word stays set after the first command instead of alternating the way probe211 sees it in the main loop.

With that the poll returns 0 and all five descriptor groups run, and the run then stopped in the core rather
than the model: `0x80001158` is `isync` (`0x4C00012C`, opcode 19 xo 150), which `engine/ppc403.js` did not
implement. It flushes the pipeline and has no architectural effect here, so it is a no-op now, and with it
the run reaches the measured target - `node engine/m0.mjs --init` ends at `0x800022B4` with `lr` =
`0x800022B4`, the `PC` `probe173` measured the machine sitting in the main loop. Nothing was tuned to make
any comparison or descriptor pass.

**Running the main loop.** That loop is `bl 0x8008A71C` at `0x800022B0`, and `0x8008A71C` is a work-queue
drain: it compares the head at `[r31+0x100]` with the tail at `[r31+0x104]` and returns at once while they
are equal, so left alone the engine spins 16 instructions per pass and nothing else. The machine's work
arrives as an external interrupt: `probe216` reads `MSR` = `0x8000` (EE) in that loop, `probe217` reads
`EXIER` = `0x10` and `EVPR` = `0x80000000`, and `probe218` puts `547,840` timebase ticks between two
interrupts - one per frame, with the handler at `0x80000500` incrementing `[0x80250034]` exactly once per
frame.

`engine/ppc403.js` had no exception model at all, so none of that could happen. It now has the pieces the
image actually uses, each read off the image rather than the manuals: `EXISR` is DCR `0x02`, because that
is what `0x80000528` reads before dispatching on bits 4, 26 and 20, and `EXIER` is DCR `0x42`; `EVPR` is
SPR `982`, because the reset stub at `0x80000088`-`0x80000090` writes the image's own base there and MAME
reports `0x80000000` in the loop (the `979` the 4xx manuals quote is never written, and a run with `979` as
EVPR takes the vector at `0x00000500` and dies there); an external interrupt with `MSR[EE]` set saves
`SRR0`/`SRR1`, clears `EE` and vectors to `(EVPR & 0xFFFF0000) | 0x500`, which is that handler; and `rfi`
restores both. `engine/m0.mjs` raises the source once per measured `547,840`-tick frame from the moment the
guest enters the loop - the frame where MAME's first interrupt lands, 591 - and drops the pending bit on
the acknowledge store the handler makes at `0x7D010007`. 365 frames of the loop take `[0x80250034]` from
`0xFFFFFFFF` to `0x16C`, one increment per interrupt, the rate MAME shows.

MAME's own source says where that byte comes from, and it is not the PPC. `src/mame/konami/hornet.cpp` maps
`0x780c0000`-`0x780c0003` to `konppc_device::cgboard_dsp_comm_r_ppc`/`_w_ppc`, and `konppc.cpp` composes the
read as `m_dsp_comm_sharc[board][0] | (m_dsp_state[board] << 16)`: the PPC sees the SHARC's byte at `+3`, the
DSP state at `+1` (0x80 from `device_start`, gaining 0x10 when the PPC writes bit 7 at `+0`), zero at `+0`
and `+2`, and *never* its own byte - `m_dsp_comm_ppc`, which a write at `+3` fills, is only readable by the
SHARC. The single thing that writes the byte the poll waits on is `dsp_comm_sharc_w`, the SHARC's own store
to its port 0 at `0x3400000`. So the poll cannot be satisfied from the PPC side at all: in the machine the
SHARC program - the one `probe215` dumped - moves that byte on its own schedule, and this engine does not run
the SHARC. MAME does, which is why the byte moves there.

The same file pins down the shared RAM at `0x78000000`. konppc allocates two banks of 64 KB
(`DSP_BANK_SIZE * 2/4` words) and the PPC's window indexes `offset + bank * 0x4000` words, with the bank
set from bit 0 of a write at `0x780C0000`; the DSP sees the other half, `bank ^ 1`. That is not cosmetic,
because the guest uses it as a hand-off: it zeroes and fills its window, then flips the bank bit in the
same store that releases the DSP from reset (`0x8000635C` fills, `0x800063CC` flips, `0x800063E0`
releases), so from the flip on, the disk-side reads through the window come from the half it did not
write. Our stand-in for the DSP has to follow each code path's own order: the two command senders post
the mailbox byte *first* and flip the bank one store later (`0x80006264`, then `0x80006274`), so their
block is still in the PPC's half when it is read, while the 0x80-byte checksum loop at `0x8000642C` runs
after the flip and its sum must come from the other half. With both modelled as the code has them, the boot is unchanged: `0x800022B4`, 73 interrupts, 58,980 LAN bytes, the same main-loop pass count.
(73 was that state's count, because the frame handler still blocked on the unanswered mailbox; with the
SHARC's own answer it takes 219 interrupts and commits a list each frame.)

That also settles what probes 221-226 could not see. The writes `probe222` never caught are the SHARC's,
made into konppc's state rather than through the PPC's program space, so a program-space tap cannot count
them; the reads `probe223` never caught are the same address, served by a device callback instead of RAM.
`probe226` compared the byte against the DSP's data-space word `0x02480000`, which is a different store (the
SHARC's own RAM), so the 75-of-83 disagreement is expected and says nothing about the mailbox. `probe225` is
also explained: the byte is not tied to the handler's message because the handler is not the one writing it.
Where a probe was simply wrong: `probe221` reported lane 3 and the tag equal at every frame boundary it
sampled, and `probe225` shows them differing (`lane3` = 0x80 against a tag of 0x00) on frames 609-614 - the
poll really does wait. Where our own bus was wrong: it returned the PPC's byte at `+0` and a hardcoded 0x80
at `+1`; both now follow the source, and a write at `+0` is decoded into the bank, DSP reset and IRQ lines
it actually controls. An earlier revision flipped the byte once per frame so the poll could pass; that rate
was invented, and it is gone.

MAME's authors hit this same register: the tail of `hornet.cpp` notes that every hang they could find
"involve[s] the 0x780c0003 register not returning how the game expected (checks against bit 7 and/or bit 6
and loops while non-zero)", and patches Teraburst around it, with Thrill Drive itself still flagged
`MACHINE_NOT_WORKING`. Leaving this poll blocked is the honest state until the SHARC runs here too.

What that blocks is precise. The guest reaches the loop and takes the frame interrupt normally - 73 of them
over 40M steps, with `[0x80250034]` stepping once per interrupt, the rate MAME shows - but the first CG send
after the loop starts waits at `0x8007E964` (`bl 0x800090A8` until the mailbox agrees with the tag at
`[channel+0x24]` in bits 6-7), and with the byte left at the boot's `0x80` against a tag of `0x00` it never
agrees. The run accordingly parked in that wait: the main loop's own pass count stopped at 158,253, the
profile was 1.13M passes of the predicate at `0x800065B0` over 40M steps, and the guest never sent another
message.
Everything past that send - whatever the game asks of the CG board in response - is unreachable until the
byte's real behaviour is measured. (This paragraph records the state before it was: the byte is now the
ported SHARC end handler's own answer, the run no longer parks, and the list is committed every frame -
see **The mailbox byte is now the SHARC's own** above.)

What that window holds is measured (`probe205`-`probe210`). The addresses the test passes are the SHARC's
own data space: `:dsp1.spaces["data"]` reads `0x03500000` = `0x0001121A` (words `0x121A`, `0x0001`) and
`0x03500002` = `0x04000000`, whose high half is the `0x0400` the second check wants, and the `0x0F`
writes land there too - frame 500 shows `0xE2000000` at `0x03500004` and `0xE2` at `0x0350000F`, frame 501
`0xF8000000`/`0xF8`, and after the loop the window rests at `0`/`0xFF`. It is all zero until frame 489 and
filled during frame 490, so these are values the board loads, not the test's own. They are readable at
every frame boundary but not per access: taps count **zero** on the PPC block `0x78000000`-`0x7800000F`
and zero again on the DSP's data space over the same window across 610 frames, like every other tap on
this driver (`probe201`). The measurement is therefore a per-frame state read of the DSP's memory - enough
to see the pattern advance about `0x16` per frame, not enough to catch one `0x0E`/`0x0F` exchange.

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
