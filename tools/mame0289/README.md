# Probes for `thrilldgkk` (MAME 0.289)

MAME is a measurement instrument here, never part of the port. Each probe prints `[pNNN]` lines to
stdout; its `runNNN.log` holds the measurement the port cites.

    ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 40 -autoboot_script probeNNN.lua > runNNN.log 2>&1

Globals used throughout: `r2 = 0x80247AA4`, `[r2+4] = 0x80250004`, `[r2+8] = 0x80250350`.

## The set

| Probe | What it measures |
|---|---|
| `probe100.lua` | Write tap on the CG window `0x78000000-0x7800FFFF`, plus cursor/length from `[r2+8]` and list dumps at frames 600-700. Found the list still parked at its 32-byte header there, and **no** writes through the CG window |
| `probe101.lua` | Cursor and length every 100 frames over 45 s: the list grows `0x20` -> `0x142E` (f1200) -> `0x2F40` (f2600), longest `0x5FB0` at f863 |
| `probe102.lua` | Full list at frames 1500 and 1800 in halfwords, plus the queue globals (`g18`, `g13`, head/tail at `+0x100`/`+0x104`). The frame-1500 dump is `tools/fixtures/list-1500.txt`, the comparison source for `verify-frame`; its frame-1800 line is `list-1800.txt` |
| `probe103.lua` | At frame 1500: the six `0x30`-byte records at `[r2+0x570]`, the per-slot words at `[r2+0x604]`, the `lha` pair table at `[r2+0x38]` |
| `probe106.lua` | Inventory of the Lua debug object (`bpset`/`bpclear`/`go`/`step`/`bplist`/`bpenable` exist; `bp_set`/`command`/`execution_state`/`console_open` do not) and a write census over the `0x7400`/`0x7800`/`0x7d00` windows |
| `probe107.lua` | The `0x7400` window with a correct PC read: 144 writes, all from `pc=80002D50` at boot. Shows the K037122 list traffic never reaches a program-space tap |
| `probe111.lua` | The `imgui` debugger: refuses `-video none` ("requires the BGFX renderer"), and with BGFX it starts stopped, so the frame ticker never advances and `-seconds_to_run` never elapses |
| `probe112.lua` | Same with `cpu.debug:go()`: the machine runs, both breakpoints install, then it stops at the boot breakpoint (`0x80002D50`) - no `save`, no `logerror`, no resume. Breakpoint actions do not execute; see §52 |
| `probe113.lua` | Frame 1800: `[r2+0x58]`/`[r2+0x570]`/`[r2+0x604]` windows, then a word scan of `0x80240000`-`0x80280000` and `0x80080000`-`0x800C0000` for the `0037` operand words. `FFC0C0C0` 0 hits, `FF000000` 31 hits, all in the queue buffer at `0x80250468`-`0x8025125c`; shows the operands are not stored on the object side (§55) |
| `probe114.lua` | The same range by halfword: `FF00` 324, `FFC0` 3, `C0C0` 3, plus the halfword dump of `0x80250400`-`0x80250500` and the queue head/tail. No stored `FFC0C0C0`; the pair is computed in registers (§55) |
| `probe115.lua` | Frames 2100 and 2400 in probe102's format (`listLength()` unchanged), plus a census of every `0026` window and every `0037` command with its operand pair in list order. Needs `-seconds_to_run 55`: 40 s stops just after 2100. Dumps are `tools/fixtures/list-2100.txt` and `list-2400.txt` (§56) |

| `probe116.lua` | Frames 1499, 1500 and 1501: the segment table `[r2+0x484]` (+0x1048), its order table `[r2+0x488]` (+0x1A4), the (sin, cos) table `[r2+0x38]` (+0x2000) and the two structs the distance gate reads. `parse116.py` splits the log into `dumps/p116-*.bin`. Measured `seg=0x8026F724 idx=0x802707AC sin=0x800C8420` (§59) |
| `probe117.lua` | Frames 1440-1500, segment and order tables every frame. Shows the list is a ring holding several frames of the road pass, and that `+0x1E == 1` at frame done is the *previous* frame's draw set: frame 1499's eleven flagged slots are exactly the eleven blocks the list gains at 1500 (§59) |
| `probe118.lua` | Frames 1490-1620, both tables every frame, to test whether the fixture's 139 blocks are this loop's output. `match118.py` finds only 11 of the 139 vertex triples in any slot - the other 128 are the object emitter's records (§59) |

| `probe119.lua` | Frames 1499-1501: the six 0x30-byte descriptors at `[r2+0x570]` (as `0x8004F994` walks them), 0x2000 bytes either side, and `[r2+0x604]`'s 0x100. Result: the descriptors are dispatch records (`+0x0C = 7`, `+0x14 = 3`, `+0x1C = 0x12`) with no coordinates - 0 of the fixtures' 128 `0021` positions appear in any of it (§60) |
| `probe120.lua` | Scans all 4 MB at frame 1500 for three consecutive words equal to a fixture position. Control (a span vertex) lands on `0x8026F724 + 4*0x28 + 0x2C`; the object positions land at `0x803E3FF4`, `+0x3C`, `+0x78`, one hit each in the whole image (§60) |
| `probe121.lua` | Dumps `0x803E3C00 + 0x2800` at frame 1500. All 128 `0021` records sit at `0x803E3FF4 + i*0x3C`: six position halfwords from `+0x00/+0x04/+0x08`, six texture halfwords from the angles at `+0x1A/+0x1E/+0x22` (`parse121.py`, `angles121.py`) (§60) |
| `probe130.lua` | Frames 1501, 1502 and 1503 through probe127's bulk route: 1501 is byte-identical to probe129's file, 1502 is identical to 1501 over all 10,240 bytes so the array is written every other frame, and the `+0x18` second triple does not move across the three (§66) |
| `probe131.lua` | Frames 1500 and 1600 plus a marker every 100 frames: the before/after captures either side of the interactive watchpoint session in `debug-capture.md`, which watches `+0x18..+0x23` of four records to date the second triple (§66) |
| `probe133.lua` | Every frame from 505 to 535 and every 50th frame from 400 to 700: the stamps hold 17,227 us through frame 513, and 513 -> 514 is the first 17,120 us interval, so the screen is reconfigured during frame 513. Also the device tags (`:screen`, `:voodoo0`, `:konppc`) and `screen.width`/`height` (512 x 384 throughout) (§42) |
| `probe134.lua` | `screen.width`/`screen.height` are properties, not methods, and read the visible area: 512 x 384 either side of frame 514, so the totals changed and the visible area did not. `device.state` is not exposed to Lua ("no-state") |
| `probe136.lua` | Dumps the SHARC's whole program space `0x000000-0x02FFFF` at frame 513 and disassembles it with MAME's own `unidasm -arch sharc`: code exists in only two pages, `0x20000-0x20FFF` (the PRNG register-memory test) and the `0x28000` shadow buffer, everything else is zeros. No store to the Voodoo window beyond the test, and none of the four timing words. Not the mode set (§42.4) |
| `probe139.lua` | One run, both passes over the four timing words: reads back `0x82`/`0x83` and scans shared RAM at frames 500, 505, 508, 511, 513 and 516 (both registers 0 until 513, `0x001B0028`/`0x01800200` at 516, 0 hits at every sample), then sweeps internal `0x00020040-0x0007FFFF`, `0x03000000`, `0x03600000` and the Voodoo window one range per frame - 0 hits everywhere except the window's own readback (`0x24000*82` and `0x24000*83`, one per chipmask). No table exists, transient or not (§42.4) |
| `probe140.lua` | Dumps the Voodoo register file through the SHARC window at frame 520: `0x80`=`0x07FD2063`, `0x81`=`0x0000019B` (vRetrace read, not the stored word), `0x82`=`0x001B0028`, `0x83`=`0x01800200`, `0x84`=`0x00000411`, `0x85`=`0x10033188`; hSync and vSync read back 0 because their read handlers are invalid. Fix on the earlier inference: backPorch is `0x001B0028` (40/27), and the logged `bp=42` is `horizontal + 2` (§42.4) |
| `probe145.lua` | Tap on the DSP's command port `0x3400000-0x34000FF`, frames 505-520: counted 0 writes. **Refuted by probe 150** - the instruction trace shows 36 writes to `0x03400000` in those same frames, so the DSP-space write tap never fires and its zeros prove nothing (§42.4) |
| `probe150.lua` | Traces `:dsp1` (debugger `trace`, the one channel that writes a readable file) over frames 505-517 while sampling `0x82`/`0x83`: 0 at 505 and 513, `0x001B0028`/`0x01800200` at 516, so the trace covers the switch. The write is the indexed store `DM(I1, 0x00) = R11` at `0x020293`, `I1` assembled from a packet in shared RAM by `0x0202B8`; pc `0x02028C` in `error.log` is the routine entry just before it (§42.4) |
| `probe153.lua` | Read channel only: shared RAM `0x400000-0x40003F` is byte-identical at frames 505-517 (`00:00000248 01:00003F80 05:00000140 0A:00004300 ...`), no window pointer in it, and the register goes 0 at 513 to `0x001B0028` at 516 in the same run. Establishes that the packet behind `DM(I1,0x00) = R11` is not resident at a frame boundary; the 64 KB pointer sweep was abandoned as too slow to finish (§42.4) |
| `probe156.lua` | Reads DSP device state (no register names exposed, all nil) and sweeps shared RAM at frame 516 for the hSync packet: none of `0x02400188`, `0x025B0027`, `0x0240`, `0x0188` exists anywhere in `0x400000-0x43FFFF`. A `-log` run deduplicates the DSP's window writes to `vRetrace[1.81]` and `maxRgbDelta[1.8C]` at pc `0x2028C`, so the routine takes a per-call register address (`0x0240` high half, low half `0x81`/`0x8C`) and the constant head at `0x400000` - which assembles `0x02483F80` - is a stale entry, not the mode-set packet (§42.4) |
| `probe158.lua` | Enumerates `:dsp1` device state: entries are **uppercase** (`PC`, `PCSTK`, `R0`-`R15`, `I0`-`I8`, ...), so lowercase lookups returning nil was a naming slip, not an API limit; works with and without `-debug` (§42.4) |
| `probe159.lua` | Reads those registers at frames 505-517: `M1 = 1`, `I0 = 0x400002` (base `0x400000`, stride one word, two reads consumed), `I1 = R1 = 0x2480000`, `PC` alternating `0x02003C` (idle) with `0x020287` (copy loop, `R11` = display-list-shaped values). The pointer really consumed is `0x02480000`, so the static head at `0x400000` is stale write-back, not the packet (§42.4) |
| `probe161.lua` | The one instrument test, three phases (sentinel `p161.phaseN`). **Phase 1** (focused, two bpsets): both installs report success, the frame counter runs 503→517 across the 23 executions of `0x020293` the trace counts in 505-517, the action's marker and `I1`/`R11`/`PC` stay zero, and `execution_state="stop"` reads back `stop` without halting. **Phase 2** (focused, no bpset): the halt reads back `run`, the machine keeps running, and `step`/`step :dsp1` leave `PC` unchanged. **Phase 3** (pristine, no focus/bpset): the halt *is* honoured - frame 507 completes, nothing follows, run killed (exit 124). Breakpoints and stepping never fire; halting works only before any console command (§42.4) |
| `probe162.lua` | The byte the 2D-ready poll reads: `0x7D000002` is **0xFF at every sampled frame from 1 to 700** (bits 3 and 4 both set), so MAME's port never releases the wait and the release condition cannot be this byte's bit 3 as §2 states — the loop's `rlwinm r4,r4,28,0x0F` + `mtcrf 1,r4` lands byte **bit 4** on CR7.SO. The engine's stub therefore uses `0xEF` to pass and `0xFF` to stall |
| `probe163.lua` | The register state at the boot init's own entry `0x80002184`, read inside an instruction-fetch tap: `cr=48000F21 lr=80000820 r1=803FFFC0 r2=80247AA4 r6=80000004 r7=00000040`, every other GPR zero. Agrees with `probe25`'s stack read (`0x803FFFC0 - 0x40 - 0x70 = 0x803FFF10`). MAME then exits 139 on the `cpu.state` read that follows, which does not invalidate the print |
| `probe164.lua` | A fetch tap on the memory-test filler's entry `0x80004AD0`: **0 entries in 900 frames**. The 403's instruction cache serves the boot code, so a fetch tap sees only cold fetches (the limit `probe163` records), and this probe measures nothing about the filler's operands. Those come from the image instead: `0x800025C0 lis 0x10000` / `0x800025D4 addic r29,r28,-0x8000` |
| `probe165.lua` | The console flush `0x80053E08`, by instruction fetch: **MAME enters it** during boot with `lr=800539D8 r3=8017F108 count=[r3]=00004000` — the same call the engine makes, so the routine is on the machine's boot path and does terminate there. Exits 139 after the print, as `probe163` does |
| `probe166.lua` | prgrom contents: `0x7F000000` = `FF FF 00 00 00 00 00 00 FF FF ..`, i.e. `713ab01.27p` with each 16-bit half byte-swapped; `0x7E000000`/`0x7E200000` = `713a04.16t` and `713a05.14t` interleaved as 32-bit words with the same swap; `u16@7F1FFFDA = 34B0`, which is the file's own tail constant (`B034` byte-swapped) and equals the byte sum of the window. With both windows modelled the engine's three ROM sums match the ROM's expected `0x8CE5`/`0xD030`/`0x34B0` |
| `probe167.lua` | The ROM-board port: `0x7D030000` = `FF FF 00 00 00 00 00 00 FF FF`, and `0x7D020000` starts with the Timekeeper's `GK713..` id |
| `probe168.lua` | That port is `FFFF` on every one of 400 frames sampled, which made a constant look like the right model. It is not: `probe174` shows the low byte starts moving once the display is up |
| `probe169.lua` | A read tap on `0x7D030000-0x7D030001` over 2600 frames: **0 hits**. Measures nothing — see `probe170` |
| `probe170.lua` | Control for `probe169`: a tap on `0x7D030000` does **not** fire even for the script's own `read_u8`/`read_u16` of that address (nor for a control read elsewhere in the window). These 403-internal ports are not visible to read taps, so `probe169`'s zero says nothing about the machine |
| `probe171.lua` | Fetch taps on the handshake exit `0x800A8B6C`, the halt `0x800A9C70` and the board check `0x800A8A38` all fire (6-10 hits in 200 frames), but every register reads `nil`: the tap asked for `pc`/`lr`/`r26` in lower case |
| `probe172.lua` | The CPU device's state field names: `PC`, `LR`, `R0`-`R31`, `TBL`, `TBH`, `CR`, `CTR`, `XER`, `MSR`, `SRR0/1`, `SR0`-`SR15`, the `F0`-`F31` doubles. Upper case only — lower-case reads return nil, which is what made `probe171` useless |
| `probe173.lua` | The machine's own boot, followed by `PC`/`LR`/`R31` for 6000 frames: it **reaches `0x800022B4`** and stays there, `PC` alternating between `0x800022B4` and `0x8008A720`/`0x8008A72C`/`0x8008A740`/`0x8008A770` (the `bl 0x8008A71C` at `0x800022B0`) with `LR = 0x800022B4`. It never touches the handshake wait `0x800A8AD0` or the board check `0x800A8A38` at a frame boundary, and `0x80002214` (the init's return after the board dialogue) is likewise not caught. `0x7D030000` reads `0x08FF` there, not `FFFF` |
| `probe174.lua` | `0x7D030000` over the whole boot, printing every change with `TBL`: `FFFF` until frame 501, then byte 1 stays `0xFF` while byte 0 becomes a free-running nibble (`04 0A 00 06 0C 02 08 0E ..`) mirroring at `0x7D030008`. Unwrapped over 3500 frames that is **100,831 timebase ticks per increment** (~327 Hz, 5.16 per 60 Hz frame). 1000 such changes are ~100.8 M ticks, inside the routine's `0x09896800` (160.5 M) timeout — which is what the loop is built for |
| `probe176.lua` | `0x7D010000`-`0x7D010010` reads `00` on every sampled frame; `0x7D040000`-`0x7D0400FF` reads `FF` everywhere except the LAN-board register at `0x7D040040`, which reads `20` at frame 200, `00` at 900 and `40` at 3000 (a live device, not a constant) |
| `probe177.lua` | A **write** tap on `0x7D010000-0x7D0100FF` does fire (the read tap does not), so the LAN dialogue's clocks are visible; but the data port read from inside the tap returns a constant `0x60`/`0x20`, i.e. the script's read of `0x7D040040` is not what the CPU sees, so the transfer's bytes stay unmeasured |
| `probe178.lua` | When the machine reaches the target: `PC == 0x800022B4` first at **frame 597**, `TBL=0CFB8238` (218.1 M ticks), and from then on 2936 of 3600 samples are in the main loop (`0x800022B4` / `0x8008A720`-`0x8008A770`). Only 3 of 3600 samples land in the POST block `0x800A8000`-`0x800AA000`, so the POST is a sliver of the boot |
| `probe179.lua` | The LAN upload port `0x7D050000`: a write tap counts **29,490 writes** - exactly the expanded size of the packet whose header is `0x7332` - so every ready wait passed, and the port reads `0x80` while the tap runs and `0x00` when idle. With `probe181` that fixes bit 7 as the ready/transfer flag and the block's idle value of offset 0 as `0x00`, which is what the boot's own table at `0x8023F330` expects |
| `probe180.lua` | Fetch taps on `0x800A89A0`/`0x800A89C4`/`0x800A89DC` (the LAN check group's return points) fire, but on *data* reads during reset (`PC=FF00078C`) with constant junk registers, never on the boot's execution. They measure nothing about `0x800A8484`'s return value |
| `probe182.lua` | Per-access read-back of the upload port: reading `0x7D050000` from inside the write tap collapsed the transfer to **1,681** writes instead of 29,490, so a read consumes the ready bit and the next write re-arms it (the reset value `0x80` probe181 saw is the board's initial arming) |
| `probe183.lua` | Every write to the block with the registers the self-test does not write read per access: the machine makes **29,492** writes in total - 29,490 upload bytes plus two `0x7D050004` stores from a *single* `0x800A8740` call - and holds `o5=00 o6=55 o9=06` throughout, so it never runs the register-test loop that the engine's second upload and ~70,000 writes come from |
| `probe184.lua` | `0x800A8484`'s table pointer `[r2+0xD0C]` (`0x802487B0`): `0x8023F330` from the first POST frame onwards, with the fifteen `{address, code}` entries the engine also walks (`7D050000:0 ... 7D050009:6`) - so the engine and machine do read the same table |
| `probe185.lua`, `probe186.lua` | Read taps on code addresses (routine entry, store site, mismatch sites, `0x800A8740`, `0x800A9DF0`) as a control for whether the machine executes them: **zero hits on all**, including `0x800A8740` which certainly runs, so code-fetch taps do not fire on this board and these two probes measure nothing. Do not use them |
| `probe187.lua` | The DSW at `0x7D000004` and the flag byte it produces at `0x80250014`: `dsw=3F` at every frame 1-900, and the flag is `00` from frame 88 to 900 (it takes the memory test's patterns in between). That is the byte `0x800A725C` turns into the LAN self-test's argument with `cntlzw` / `rlwinm r3,r3,27,0x07FFFFFF`: `0x3F` stores 0, so `r28 = 0x400` and the fork at `0x800A9DC8` takes the **short** path (one upload, no register loop) |
| `probe188.lua` | The M48T58 bytes the game-ID check sums, read through the CPU space at `0x7D020000`: `47 4B 37 31 33 00 00 00 19 98 4B 2A 41 00 A8 C1 ...`, constant from frame 20 to 800 and identical to the first 16 bytes of the NVRAM image. That is the address `hornet.cpp` maps the chip at (`map(0x7d020000, 0x7d021fff).rw("m48t58")`); a window based at `0x7D010000` reads zeros there and fails the check |
| `probe189.lua` | Port 2 (`0x7D000002`) and the status byte `0x7D000003`, read through the CPU space once per frame for 800 frames: `in2=FF` throughout, `in3` changing `F0` -> `F4` at frame 202. So the address space's port 2 is the ioport's `0xFF` (probe162) - the poll is skipped by the code itself, not satisfied by a low bit |
| `probe191.lua` | The CG comm register `0x780C0000-0x780C0003` over the boot: a write tap fires **7 times**, all 16-bit stores to `off=00` (mask `FFFF0000`, i.e. the lane 0/1 half, data `0000`, `0001`, `0003`), and the 32-bit read is `0x00800000` (lane 1 = `0x80`, the DSP status). During the 2D init's assert (frames 488-532) lane 3 moves through `0x82 0xEC 0x80 0x00` while the host still only writes lane 2, so the CG board's DSP is answering; `0x80004590` compares that lane against the toggled host shadow at `0x80250330` |
| `probe192.lua` | The same frames with the host shadow beside lane 3, plus read/write taps on the comm register: the write taps fire only for the 7 boot writes, and its read taps fire zero times even on addresses the code provably reads (see `probe193`), so they measure nothing; a shadow read through `*(0x80247AAC)+0x24` lands on `0xFF` bytes, so the host's r2 differs from the engine's and that pointer is not the shadow. Use `0x80250330` directly, as `probe193` does |
| `probe193.lua` | Reads `0x80250330` directly: `shadow=0x80` and `lane3=0x80` (f490), `0x00`/`0x00` (f492), `0x80`/`0x80` (f494), continuing to alternate together through the main loop (f514 `0x80`/`0x00`, f534 `0x80`/`0x80`, f538 `0x00`/`0x6E` at `+0x24`). A RAM read tap on the shadow fires **zero** times in 545 frames while the value clearly changes, so **read taps do not fire on this board** - only write taps do, and the earlier "the machine never reads lane 3" readings were that artifact. Its write tap on the shadow is as blind as the read tap, so whether the CPU writes `0x80250330` stays **unobserved** |
| `probe197.lua` | The DSP's state beside comm byte 3 across the init. Its register lookups were wrong (`"pc"` instead of `"PC"`), so it printed `dspPC=FFFFFFFF` and measures only the bytes: byte 1 = `0x80` throughout (that is `m_dsp_state`), byte 3 = `00` until frame 487, `82` at 488, `EC` at 489, `80` at 490, then `00`/`80`. Superseded by `probe198` |
| `probe198.lua` | The same frames with the DSP state read correctly: at frames 480-487 `dspPC=00020004`, `mode1=0000`, `imask=0003` (the SHARC still in its boot ROM), then at **frame 488** `dspPC=0002008F`, `mode1=1000`, `imask=0183` - it is executing, in the same frame byte 3 becomes `0x82` - and from frame 490 it sits in `dspPC=0002003C` (`JUMP 0x2003B` / `IDLE`) while byte 3 toggles `0x80`/`0x00`. So byte 3 is written by the CG program, not by the host. Dumps 0x800 bytes that are **not** usable for disassembly (`read_range` packs differently from `read_u64`); `probe199` is the dump to use |
| `probe199.lua` | Dumps program RAM 0x20000-0x203FF word by word (`read_u64`, 8 bytes each) at frame 490, disassembled with `unidasm -arch sharc` (which consumes 8 bytes per instruction here). The code that drives byte 3 is `0x20086`-`0x20095`: `R1 = DM(0x00, I0)` (the host's byte, from `m_dsp_comm_ppc`), `R1 = BTGL R1 BY 7`, `DM(I0, M0) = R1` (the DSP's answer, into `m_dsp_comm_sharc`), then `R0 = DM(I0, M0)` and `COMP(R3, R0)` waiting for the host's echo, inside `LCNTR = 0x0080, DO (0x20095)` - a 128-exchange bit-7 link test, the mirror of the PowerPC's `0x80004590` |
| `probe200.lua` | The SHARC's own registers at frames 486-500, which settle the toggle: `R14 = 0x80` (so `R1 = R1 AND R14` keeps bit 7 only), `R12 = 0xFF`, `R3 = 0x80`, `I0 = 0x03400000`, `M0 = 0`, and `R1` = `0x82`/`0xEC` at frames 488/489. Data-space taps on 0x03400000 fire **not at all** (like the PowerPC's read taps), so the mailbox traffic itself still cannot be observed; the register values are what this probe adds |
| `probe196.lua` | The same lane taps as `probe195` kept to **frame 3000**, counted per lane and per PC: over the whole run the comm register takes **7 writes, all lane 0**, all at frames 213-215 (`80006970`, `8000699C`, `80006794`, `80054230`, and `80004780`/`800047CC`/`800047DC` from the watchdog routine), and **zero** to lane 1, lane 2 or lane 3. The shadow tap stays silent too, which is unobservability rather than absence (RAM taps do not fire here). Lane 3 nonetheless changes by itself - `00`->`80`->`00` at frames 591, 593, 595, 601, 603, 605, 607 - so the byte is the CG board's, and `probe195`'s window was not the reason for its result |
| `probe195.lua` | Separate **write** taps on lane 0 (`0x780C0000`), lane 3 (`0x780C0003`) and the shadow byte (`0x80250330`), with frame, PC and data, over frames 480-600: **zero writes to lane 0 and lane 3** while lane 3 and the shadow keep changing (`lane=00800082` at f488 down to `00800000` at f492). The lane taps are the ones that work - the same tap catches the boot's 7 lane-0 writes in probes 191/192 - so the host runs neither the loader's `sth` at `0x800063D4`/`0x800063E8` nor the handshake's `stb` at `0x80004614`; the shadow tap is blind, since RAM taps do not fire here (probe193), so it marks the shadow **unobserved**, not unwritten |
| `probe194.lua` | The gate `0x8000590C` tests before it runs the CG init: `p4 = *(0x80247AA8) = 0x80250004`, byte `0x8025000F = 0xC0`, so bits 6-7 are set (`andi. r5,r5,0xC0` non-zero at `0x80005934`) and the CG init at `0x80005990` does run on the machine; `p8 = 0x80250350` -> block `0x8025030C` with `+0x10 = 0x000306F9`, `+0x18 = 0x78000000`, shadow `0x80`/`0x00`. Cleared byte means `li r3,1` at `0x80005984`, the failure the engine hit before this |
| `probe181.lua` | The LAN register block `0x7D050000`-`0x7D05001F` byte by byte over 800 frames. Rest state from f250: `00 00 03 FF 00 00 55 55 00 06 ..` with offset 2 counting up one per 50 frames (`01`..`06`), then after f600 `00 30 08 FF 01 00 55 55 00 06 00 20 04/08 .. 01 FC 00 00` - i.e. a counter in offset 2, `0x55 0x55` at 6/7, `0xFF` at 3, a `0x04`/`0x08` heartbeat at 0x0B, `0x30` at 1 and `0x01 FC` at 0x1B/0x1C. The block is a live device, not zeroes |
| `probe142.lua` | Taps the PowerPC's whole PCI aperture `0x74000000-0x7FFFFFFF` on `:maincpu`: 447032 writes over the run, 0 in every frame of 505-520 - none in the video span `0x200-0x23F`, none anywhere else in the aperture - so the mode set does not travel the PPC/konppc wire (§42.4) |

Probes 104, 105 and 108-110 were deleted with their logs: they produced no measurement, because of
the mistakes below. Probes 122-124 were deleted too: two were diagnostics of the headless debugger
and the third segfaulted MAME, so their findings live in item 7 rather than as scripts.

## Mistakes already paid for (do not repeat)

1. **`cpu.state["PC"]` does not exist.** The register is `"pc"`, lower case. Read through `pcall` it
   returns `nil` and a helper that falls back to `0` turns every comparison into a silent miss — that
   is why probe105 recorded nothing while the loop was running. Read the register with a small
   fallback over `{ "pc", "PC" }` and `error()` when neither works, so the failure is loud.
   Note that older probes from before this was understood (`probe15`, `probe22`-`probe24`, `probe55`,
   `probe69`) still use the `"PC"` idiom; where their logs show a PC column it reads `0`, and only
   their memory measurements are trustworthy.
2. **`cpu.state` only works inside a CPU-context callback** (a read/write tap). From a frame notifier
   the access throws, which killed probe110's `frames == 40` branch before it printed. Frame notifiers
   are for memory reads via `space:read_u8`; registers need a tap.
3. **Boot addresses are not periodic.** `0x80002D50` executes ~144 times during boot and never again,
   so a breakpoint installed at frame 40 on that address proves nothing (probe109).
4. **Breakpoint actions do not run under `-debugger none`.** `cpu.debug:bpset` works and halts the CPU
   (probe106's counters froze at frame 600), but its `logerror`/`save`/`g` action produced no output
   and no file. Actions need a console.
5. **CG RAM writes are invisible to program-space taps.** `0x7800xxxx` saw 0 writes and the `0x7400`
   window only boot traffic, so a tap cannot attribute or capture the display list. Use the list dump
   (`probe102`) or the debugger console.
6. **`-debugger imgui` is not a headless route.** It needs BGFX, starts the machine stopped, and does
   not execute breakpoint actions - a breakpoint just halts. Actions belong to the debugger console,
   so `-debugger windows` plus one typed `bpset`/`go` is the only route left (§52).

7. **Lua-armed watchpoints segfault MAME; `dbg:command` output never comes back.** `-debug -debugger
   none` does run windowless (1100 frames reached) and both handles exist: `manager.machine.debugger`
   with `command`, `execution_state` and `visible_cpu`, and `cpu.debug` with `bpset`, `wpset`,
   `bpenable`, `step` and `go`. But `cpu.debug:wpset(space, 0x803E3FF4, 4, "w")` - and the shorter
   `wpset(addr, 4, "w")` and five-argument spellings - kills the emulator with exit 139, so a
   watchpoint cannot be armed from Lua at all. `manager.machine.debugger:command("help")` returns
   `true` with a `nil` result: the command executes and its output stays in the debugger console,
   which `-debugger none` does not have, so `-debugscript` with `wpset 0x803E3FF4,4,w` plus `go` arms
   silently and logs nothing. The halt PC therefore needs a console session (§52,
   `debug-capture.md`). Do not read a `pc=?` column as "the PC is unavailable": register reads only
   work inside a CPU-context tap (item 2), and neither a frame notifier nor a periodic callback is
   one - that mistake was made once in §63. `-debugscript <file>` and `-debuglog` do exist here and the script runs
(the banner lands in `debug.log`), but a `wpset ... { logerror ... }` action writes nothing to
`error.log` or `debug.log` - including a control watching `0x80250400`, which the list pass writes
constantly - so watchpoint actions still need a console (§66).

8. **A main-RAM write tap sees only sweeps, and its `pc` is garbage.** `install_write_tap` must be
   given the masked mirror (`0x003E3FF4`, not `0x803E0000`: MAME answers "start address is outside of
   the global address mask 7fffffff, did you mean 3e0000 ?"). With that, the tap fires - 11,520 writes
   over the object array by frame 1500, which is exactly 6 sweeps of its 1,920 words - but the array's
   contents change between frames 1500 and 1560 (1,065 of 1,920 words) with **zero** tap-visible writes
   in between, and a control tap on the segment ring records 670 writes where per-frame rewrites need
   tens of thousands. So RAM taps do not see the per-frame stores at all. Inside a RAM tap
   `cpu.state["pc"]` also returns `0xFF000750` for every write - not a code address - while the same
   read from an I/O-space tap (`0x74xxxxxx`, probe107) returns real PCs like `0x80002D50`. Do not use
   a RAM tap to attribute a writer; see §64.

## Capturing registers (not yet done)

`r16`, the `+0x40` byte of the `0026` span records and the `0037` command's operand pair are still
declared inputs (§49-§52, §55). Frame 2100 rules out the vertex-value threshold that fitted frame
1800's eight pairs and flips the alternation's phase, so the pair stays caller state (§56). The capture
that would remove them is interactive: `debug-capture.md` has the exact commands for a
`-debugger windows` session.

The segment side is now captured (`probe116`-`probe118`, §59): the table, its order table and the
(sin, cos) pair table all come out, and the dump reproduces eleven of frame 1500's blocks exactly.
The object side is captured too (`probe119`-`probe121`, §60), though not where §59 expected: the six
`0x30`-byte records at `[r2+0x570]` are dispatch descriptors and `[r2+0x604]` holds none of it. The
128 `0021` records come from an array of 0x3C-byte entries at `0x803E3FF4 + i*0x3C`, and all twelve
of their halfwords are reproduced from it. What stays uncaptured is the *producer* of those entries. §61 ported and
ran the per-object update `0x8000C704` and the `0x8004F994` descriptor pass anyway, and the
measurement excludes them: the update writes two IO bytes, and the one live descriptor's handler
(`0x8004EAEC`) is a 256-word CG-board copy. The `sth 0x22` / `stw 0x38` store sites belong to the
0x28-stride segment ring (`lwz r12,0x484(r2)` at `0x80075DBC`), not to the object array. Finding the
writer needs a write watchpoint on `0x803E3FF4` (`debug-capture.md`). `-seconds_to_run` is wall-clock, so "frame 1500" is not the same game frame in two
runs; compare by content (vertex words), never by frame number alone. Every automated route was tried and is documented in §51 (Lua debugger,
breakpoints, write taps) and §52 (imgui); do not spend another probe on them.
| `probe201.lua` | Lane-3 read/write taps plus a tap on the whole `0x78000000` block, with a per-frame read-back sum: **every tap counts zero**, like `probe193`'s RAM tap and `probe200`'s SHARC tap, so the CG register and shared RAM are not observable by tap on this driver. Read-back still works from Lua: the block sums to `0` at frame 520 and `0x6D7A5` at 600 |
| `probe202.lua` | The block sum and `PC` once per frame over 480-620: `PC` sits at `0x8000635C` (the zeroing loop) at frame 487, in the `0x80004590`/`0x800047DC` exchange for frames 488-532 with the block still **zero**, then the block is filled within frame 533 and the game continues at `0x80002858`. So the exchange loop runs before the re-download, and `0x800064B8`'s compare happens after it |
| `probe203.lua` | `emu.register_periodic` fires exactly **once per frame** here (599 calls in 599 frames), so an eight-instruction window like the compare's basic block is invisible at that granularity - `hits=0`. Register reads at frame boundaries work; finer sampling does not |
| `probe204.lua` | The SHARC's `PC`, `R8`, `R12`, `R14`, `R15`, `USTAT1`, `I15` per frame through the init. **`R8 = 0x0002FCC9`** from frame 525 on, with `I15` moving `0x20282` -> `0x2028C` inside the `0x20096`-`0x200A5` checksum window - the same sum the PowerPC's `0x80006390` takes over the block, so the DSP's 14-bit checksum and the host's `r23` are the same number |
