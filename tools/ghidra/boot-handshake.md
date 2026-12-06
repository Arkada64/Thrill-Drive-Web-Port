# The boot stall at `0x8000AA10` — what it really is, and what to stub

**Short version:** `0x8000AA10` is not a CG/SHARC handshake. It is the inner loop of
`udelay(us)`, which kicks the watchdog while it waits on the timebase. The machine sits there
because its caller polls **bit 3 of `0x7D000002`** (sysreg offset 2, `I/O port 2`) every 16 ms
(§11 decodes the branch instruction to prove which bit). Clear that one line and the boot proceeds
into the main loop and stays there. The CG board is **never read** during boot — 7 byte writes to
`0x780C0000` and nothing else.

This supersedes the earlier note in `k001604-map.md` that called the stall a "CG-board wait".

---

## 1. `0x8000AA10` is the body of `udelay(us)`

Entry is `0x8000A9D4` (the prologue puts `stmw r26,-0x18(r1)` before `stwu r1,-0x50(r1)`, which
is why a prologue scan for `stwu r1` alone lands on `0x8000A9E8`):

```
8000a9dc  addi  r31,r3,0          ; r31 = microseconds
8000a9e8  stwu  r1,-0x50(r1)
8000a9ec  slwi  r31,r31,5         ; us -> ticks (32 MHz: 32 ticks/us)
8000a9f0  addic r30,r3,-0x3cb0    ; 0x10000 - 0x3cb0
8000a9f4  bl    0x80001528        ; mftblo
8000a9f8  lis   r6,0x7d01         ; r6 = 0x7d010000, the sysreg WRITE block
8000a9fc  neg   r27,r3            ; r27 = -start, so r3 = elapsed (mod 2^32) below
8000aa00  addic r28,r6,0x2f70     ; r28 = 0x7d012f70
8000aa10  ...                     ; the "stall" address
8000aa14  stb   r29,-0x2f6a(r28)  ; 0x7d010006 = 0
8000aa18  stb   r29,-0x2f6a(r28)  ; 0x7d010006 = 0
8000aa1c  stb   r26,-0x2f6a(r28)  ; 0x7d010006 = 0x80   <- WDTCLK
8000aa24  bl    0x80001528        ; mftblo
8000aa28  addc  r3,r3,r27         ; r3 = elapsed ticks
8000aa2c  cmplw r3,r30
8000aa30  cmplw cr1,r3,r31
8000aa38  blt   cr1,0x8000aa10    ; loop while elapsed < us*32
```

`0x7D010006` is sysreg offset 6, and `hornet.cpp` handles it as
`case 6: m_watchdog->reset_line_w(BIT(data, 7))` — **`0x80` is WDTCLK**. So this loop exists to
keep the watchdog fed during a busy wait. That also explains the earlier failure mode: nop'ing
the back edge at `0x8000AA38` stops the kicks, the watchdog expires, and the CPU lands on the
PPC403 reset vector (`0xFF000xxx`, seen as `pc=FF000820` in `probe16`). Nothing was being thrown
away by a bad patch — the watchdog was simply starving.

`udelay` itself is correct and needs no stub. `0x8000AA10` is only where the PC happens to be
sampled, because that is where all the time goes.

## 2. The condition it is really waiting for

Callers of `udelay` are identified by reading the saved LR out of the delay frame: `udelay`
stores LR at `8(old r1)` before the `stwu`, i.e. at `r1+0x58` of its own frame (`probe18`).
During the stall that consistently reads `0x800A7148`, inside the function at `0x800A70F0`:

```
800a7130  lbz    r4,-0x2f7e(r29)      ; r29 = 0x7d002f80 -> reads 0x7d000002
800a7134  li     r3,0x3e80            ; 16000 us = 16 ms
800a7138  rlwinm r4,r4,0x1c,0x1c,0x1f ; low nibble -> CR7
800a713c  mtcrf  1,r4
800a7140  bns    cr7,0x800a715c       ; bit3 == 0  -> done
800a7144  bl     0x8000a9d4           ; udelay(16000), which kicks the watchdog
800a7148  lbz    r4,-0x2f7e(r29)
...
800a7158  bso    cr7,0x800a7144       ; bit3 == 1  -> wait another 16 ms
```

So the boot waits for **bit 3 of `0x7D000002` to be 0** (asserted-low "ready"/"not busy"), 16 ms
per attempt, indefinitely. The bit is not bit 0: `rlwinm 0x1c,0x1c,0x1f` lands the byte's bits 0-3
on CR7's LT/GT/EQ/SO and both branches use `BI=31`, i.e. CR7.SO — decoded in §11. `r29 = 0x7D002F80` was recovered from `udelay`'s `stmw` save area at
`r1+0x44`; the `-0x2F7E` bias turns it into `0x7D000002`, the same idiom used by the other
`0x7d00` readers (`lis 0x7d00` + `addic 0x2f80`).

## 3. What MAME puts on that line

`hornet.cpp`:

```
map(0x7d000000, 0x7d00ffff).r(FUNC(hornet_state::sysreg_r));
map(0x7d010000, 0x7d01ffff).w(FUNC(hornet_state::sysreg_w));
...
case 2: // I/O port 2
    r = m_in[2]->read();
```

Offset 2 is a plain input port. `IN2` defines the coin and service lanes as active-low (idle =
1) and leaves bit 3 set, which is the line the boot polls — so this port, as MAME drives it, does
not satisfy the wait. There is no device on the real board answering either: this is the CPU
board's own I/O port, and the game is waiting for a line the harness pulls low.

What that means for the *emulator* is not what was assumed here earlier. `probe27` installed a
read tap that provably never altered a value (`forced=0`) and the machine still left the poll:
PC `8000AA28` at frame 300, `800022B4` at frame 597. So MAME does **not** hang at the boot, and an
earlier version of this section, which said it did, was wrong (§11).

Whether the line is a drive-board ready signal or a cabinet input is still not settled; what is
settled is that the software only reads it once per pass and looks only at bit 3.

Reads and writes of sysreg 2 are unrelated: writes at `0x7d010002` are the parallel-data
register (`case 2` in `sysreg_w`), reads at `0x7d000002` are I/O port 2.

## 4. Proof that this is the whole stall

`probe19.lua` installs a read tap on `0x7D000000-0x7D00FFFF` and returns the byte at lane +2
(`mask 0x0000FF00` = `0x7D000002`) as 0. Nothing in ROM or RAM is patched. MAME reports tap
offsets word-aligned with the lane in the mask, so the poll appears as `000:0000FF00`.

```
f=240  pc=80054004  forced=3
f=360  pc=8000AA10  forced=9      <- still finishing the wait
f=600  pc=80002C0C  forced=9      <- out, running init
f=900  pc=8008A770  forced=9
f=1200 pc=8008A728  forced=9      <- main loop from here on
```

`probe20` keeps the override for 60 s: the PC stays in `0x8008A728`/`0x8008A740`/`0x8008A770`,
which is `0x8008A71C`, the work-queue dispatcher called from the post-init loop:

```
800022b0  bl 0x8008a71c
800022b4  b  0x800022b0
```

`0x8008A71C` pops one entry from a 32-entry queue at `[r2+4]` (head at +256, tail at +260,
handler `0x800146B4`) and returns when empty — the normal "run the frame's queued work" loop.
After the override the boot therefore behaves like a running machine; before it, it never leaves
`udelay`.

The override count varies between runs (7 vs 9) because the boot path differs slightly run to
run, as noted earlier — the number of polls is not fixed, the condition is.

## 5. What the CG board is actually asked for at boot

With the stall removed, `probe20`/`probe21` count every access in `0x78000000-0x7800FFFF`
(CG shared RAM) and `0x780C0000-0x780C0003` (CG comm), read and write:

* **shared RAM: zero reads, zero writes.**
* **comm: exactly 7 byte writes to `0x780C0000`**, all within two frames of each other, then
  nothing for the rest of the run:

```
pc=80006970  data=00    (in this order)
pc=8000699C  data=01
pc=800047DC  data=00
pc=80004780  data=01
pc=80006794  data=01
pc=800047CC  data=03
pc=80054230  data=03
```

Those PCs are the same 2D/CG init functions already mapped in `k001604-map.md` (`0x6720`,
`0x66d0`, `0x4800`-region, `0x5419c`), i.e. the CG comm byte is part of that init sequence, not a
handshake. Values 0/1/3 look like board select / reset / IRQ acknowledge, in that order.

* **K001604** sees the same init write pattern as before — `0x00 04 08 0C 20 24 28 2C 30 34 54`,
  two writes to `0x32`, nothing at `0x60`/`0x6C`. The 2D chip is still never enabled.

So for booting there is **no SHARC/CG protocol to implement**: the PPC talks *at* the CG board and
never listens. The SHARC runs its own program from the CG-board EPROM and drives the Voodoo; that
is a rendering question, not a boot-handshake one, and it is untouched by this work.

## 6. Stub contract for the port

| access | hardware | port behaviour |
|---|---|---|
| read `0x7D000002` | I/O port 2, active-low lines | **bit 3 = 0** (ready). Other bits: 1 (idle) is safe |
| write `0x7D010002` | parallel data register | latch and ignore |
| write `0x7D010006` | watchdog, bit 7 = WDTCLK | ignore; no reset needed, the port has no watchdog |
| `udelay` (`0x8000A9D4`) | busy wait + watchdog kick | either run as written or short-circuit; it only delays |
| read/write `0x780C0000-3` | CG comm byte | accept writes, return 0 on read (never read at boot) |
| `0x78000000-0x7800FFFF` | CG shared RAM | untouched during boot |

Implemented in `port/src/sysreg.js` (`createBusStub`, zero-dependency ES module): sysreg 2 reads
`0xF7` (`0xFF` with bit 3 pulled low), offsets 2 and 6 of the write block are latched and ignored (as is everything else in it),
and the CG comm byte accepts writes and returns 0.

Nothing in this list is a protocol: a port that returns 0 for sysreg 2 and swallows the CG comm
writes will boot. The first genuinely CG-dependent code is the 3D path, which is out of scope
here.

## 7. After the wait: the NVRAM gate and the "2D init"

The poll's exit at `0x800A715C` runs one print, one check, and then either continues or stops:

```
800a715c  addi r3,r27,0        ; r27 = the same check's result from 0x800A70A0
800a7160  bl   0x80046694      ; CR7 dispatcher onto three message routines (0x80047958/44/30)
800a7164  bl   0x80046754      ; Timekeeper NVRAM checksum check -> bitmask in r3
800a7168  cmpwi r3,0
800a7170  beq   0x800a7198     ; verified -> carry on
800a7184  addic r31,r4,0xd40   ; 0x3d40 = 15680
800a7188  bl    0x8000a9d4     ; udelay(15680)
800a7194  b     0x800a718c     ; forever: an uninitialised cabinet stops here
800a7198  bl    0x8004c608     ; write 0xff to 0x7d010000 and 0x7d010001, return
```

`0x80046754` is not 2D code. It verifies the **M48T58Y Timekeeper NVRAM** —
`map(0x7d020000, 0x7d021fff).rw("m48t58", ...)` in `hornet.cpp` line 958 — by adding three blocks
of the image and comparing each complement with a word stored in the image itself:

| block | range | compared with | bit if it fails |
|---|---|---|---|
| 1 | `0x7D020020` + 56 bytes | `0x7D020010` | 0 |
| 2 | `0x7D020058` + 1440 bytes | `0x7D020012` | 1 |
| 3 | `0x7D0205F8` + 1472 bytes | `0x7D020014` | 2 |

0 means the image is self-consistent; 7 is the mask for an image that has never been set up.

And the "2D init" that the verified branch leads into, `FUN_0004C608`, is three instructions: 
`lis 0x7d01` / biased `stb 0xff` to `0x7D010000` and `0x7D010001` (the two 7-segment digits, all
segments off) / `blr`. It is called 2D init by position, not content.

### The image itself

The ROM set ships `gk713ka_m48t58y.35d` (8 KB, sha1 `0617e2e2a0078854e2344412f8c4fbee22452ba1`):
it starts with the ID string `GK713` and has **zeros** at `0x10-0x17`, and all three blocks sum to
zero there — so the factory image fails all three checks (mask 7) and takes the fatal branch. A
machine that has completed setup holds the complements instead; the local `nvram/thrilldgkk/m48t58`
after a run reads `0xFC18`/`0x92CB`/`0xFFFF`, exactly the complements of its own block sums.

### Who writes the words

`FUN_000469DC`. Scanning the image for stores into the window
(`scripts/find_nvram_stores.py`, per-word decode so the stream cannot desync) lists them:

```
8004663c  stbu r0,1(r3)          ; clears the image upward from 0x7d020000
80046ac8  sth  r5,[r3-0x2f50]    ; 0x7d020010
80046acc  sth  r0,[r3-0x2f4e]    ; 0x7d020012
80046ac4  sth  r4,[r3-0x2f4c]    ; 0x7d020014
80046ad0  sth  r4,[r10+20]       ; the same three into a RAM mirror
```

The routine adds the same three blocks the gate checks (56 bytes at `0x20`, 1440 at `0x58`, 1472
at `0x5f8`), takes each complement and stores it — the gate's exact inverse — and it is called
from **23 sites** (`0x80047160`, `0x80047288`, `0x8008A394`, `0x8008DCC0`, ...). So the words are
not set by a first-boot path: every call that writes NVRAM restores them, which is why a fresh
image ends up consistent by the time the boot reaches the gate.

Why the live census never saw it — and why it was abandoned:

* `probe22` (ADC read tap first, NVRAM write tap second): the override fired (`forced=7`) and the
  write tap counted **0** stores, although the words went from `0` to the complements during the
  same run.
* `probe23` (write tap over `0x7d000000-0x7d05ffff`) and `probe24` (write taps on the two mapped
  windows, override installed **last** on purpose to avoid any overlap): in both, no read in
  `0x7d000000-0x7d0000ff` fired at all (`adcReads=0`, `forced=0`), and the machine sat at
  `0x80054004` — the `0x74000016` poll — before stalling at `0x8000AA10`. Both runs therefore took
  a different path from `probe22` and never reached the ADC wait, so the census covers the wrong
  code, not a store that is missing.

So the probe was fixed as far as ordering and range go and still did not measure the thing: with
those taps installed the boot does not follow the path being observed, and **why is not
established**. Rather than build the finding on an instrument that changes what it measures, the
store was located statically, which needs no taps: `scripts/find_nvram_stores.py` decodes the
image word by word and follows `lis`/`addi`/`addic` values into each store's effective address.

Port: the window and its factory image are `port/src/timekeeper.js`; the gate is
`verifyTimekeeper`, the game's writer is `initialiseTimekeeper` (0x800469DC's tail), the LED
stores are `ledsOff`, and `start2d` runs poll → writer → gate → LEDs in `port/src/boot.js`. The
stub starts from the factory image with **no invented values**; the words come from the game's own
routine run over that image, which yields `0xFFFF`/`0xFFFF`/`0xFFFF` because the factory blocks are
all zero. Where the ROM would spin in `udelay(0x3D40)` the port reports `halted: true`.

## 8. Into the main loop

### The caller of the wait routine

The routine that contains the poll does not start at `0x800A70F0`. It is entered at **`0x800A6F58`**,
and the call site is **`0x80002210`** in the boot init:

```
800021f8  bl   0x80001570      ; MSR, external interrupts off
80002208  bl   0x80045e84
8000220c  addi r3,r30,0
80002210  bl   0x800a6f58      ; <- the wait, the NVRAM gate and the LEDs
80002214  bl   0x8004c608      ; LEDs off again, unconditionally
80002218  bl   0x80052f10      ; and then fifteen more init calls
...
800022a0  bl   0x80001580      ; DCR 0x42 |= 0x10
800022a4  bl   0x80001560      ; MSR |= 0x8000, external interrupts on
800022a8  li   r0,1 / stw r0,[r31]   ; boot flag at 0x8007A120
800022b0  bl   0x8008a71c      ; the loop
800022b4  b    0x800022b0
```

How the caller was found, since no static call site exists for `0x800A70F0` and no literal pointer
to it is in the image: `probe25` reads the stack while the machine sits in `udelay`. `udelay`'s own
saved LR is at `r1+0x58` and reads `0x800A7148`; its caller's frame is `r1+0x50`, whose saved LR at
`+0x78` — `r1+0xC8` — reads **`0x80002214`**, the instruction after the call. That is the return
address, so the call is from `0x80002210`, which disassembles as `bl 0x800A6F58`.

The earlier guess that the routine started at `0x800A6F70` was wrong: that is the `stwu` of the
frame the poll runs in, 0x18 bytes into the routine.

### It is the invalid-NVRAM path

`probe25` also ran with the default (already initialised) nvram directory and needed **no override
at all**: the boot went to `0x8008A728`/`0x800022B4` by frame 600 with `forced=0` and never entered
the ADC wait. With a fresh directory it enters the routine and stalls there. So `0x800A6F58` is the
service/"NVRAM is not set up" path, and a cabinet that has been set up does not take it — which is
why nothing static calls it unconditionally.

### The first init call, `0x80052F10`

It is the settings merge, and it is what makes the NVRAM image non-blank:

```
80052f50  bl   0x800469a0     ; copy the 0x38-byte live record ([r2+1316]) to the stack
80052f54  lbz  r4,[r31+6]     ; slot record = [r2+1580] + (byte[r2+82] << 4)
80052f5c  cmplwi cr7,r4,0xff  ; 0xff = field not set, leave the record alone
80052fb0  stb  r4,[r1+96]     ; record[0x20] = slot[6] ... through slot[12] -> record[0x26]
80053044  cmpwi r28,0         ; record[0x27] is a dirty byte: non-zero forces a flush
8005304c  stb  r30,[r1+103]   ; ... and is cleared on the way
80053058  bns  cr4,0x80053060 ; otherwise flush only if a field actually changed
8005305c  bl   0x800469dc     ; r3=0x20, r4=0x38, r5=the stack record
```

`0x800469DC` is the writer from §7: it copies those 0x38 bytes to NVRAM offset **0x20** — which
is checksum block 1 exactly — and then restores the three words. So the settings record and the
gate's first block are the same bytes, viewed from two directions.

Port: `applySettingsRecord` and `flushSettings` in `port/src/boot.js`. The records themselves live
in RAM the port does not model yet, so `createSettingsState` starts them zeroed: the call runs, the
merge finds nothing to change, and no NVRAM write happens on a fresh machine.

### The second init call, `0x80052E78`

The companion check: it copies the same 0x38-byte record and returns **1 if any of the seven fields
at record `0x20-0x26` is still `0xFF`**, 0 if all are present (`li r3,1` / `li r3,0` around the
`cmplwi ...,0xff` chain at 0x80052E9C-0x80052EEC). That is the value `0x80002220` tests:
`cmpwi r3,0` / `beq 0x8000222C` — non-zero means the record is incomplete and the boot calls
`0x80052554` at `0x80002228` (the default-settings path, not ported), zero means it skips that call.

Port: `settingsFieldsPresent` in `port/src/boot.js`, returning 1/0 like the routine rather than a
boolean. `bootSequence` reports `stage: 'init-2-of-16'`, the step's `{ result, complete }`, and
`skipped: [0x80002228]` when the call is not taken — so `next` points at `0x8000222C` on a complete
record and at the conditional `0x80052554` call on an incomplete one.

### The third init call, `0x80046658`

It is the NVRAM image load, and it identifies the checksum blocks from the other direction.
`0x800469A0` is not a generic memcpy — it adds `r3` to `[r2+1316]`, the NVRAM base pointer — so the
four calls in this routine are four reads off the bus:

```
80046664  bl 0x8004788c   ; 0x10  bytes from 0x7d020010 -> runtime block +0x10 (checksum words)
80046668  bl 0x800474b8   ; 0x38  bytes from 0x7d020020 -> settings record, then unpacked
8004666c  bl 0x800474a4   ; 0x2d0 bytes from 0x7d020058 -> score buffer      (block 2)
80046670  bl 0x80047470   ; 0x5c0 bytes from 0x7d0205f8 -> history buffer     (block 3)
```

0x20+0x38 = 0x58, 0x58+0x2D0 = 0x328 and 0x5F8+0x5C0 = 0xBB8: the read lengths land exactly on the
port's block boundaries, which is the independent confirmation that `CHECKSUM_BLOCKS` is right.

`0x800474B8` then unpacks the 0x38-byte record into the runtime globals at `[r2+4]` — 31 byte fields
with range clamps (`> 7 -> 3`, `not one of 5/10/15/20 -> 15`, `<= 1 -> 0` and so on, several derived
from the selector byte at `+81`), one `stb` of a signed halfword's low byte at `+89`, and five `sth`
into a player block at `[r2+536]+128`. `0x800472BC` validates the history block's four clock bytes
and zeroes them when they are nonsense or the clock is stopped (`0x80045F08`, bit 0 of
`0x7d021ff9`). It also carries a compiler quirk worth keeping: the hour check's `bgt` still tests the
*previous* compare, so record byte 2 is loaded and compared but never range-checked.

### The history bookkeeping, `0x80047194`

The routine `0x80046658` ends with keeps a 364-day ring in block 3. `0x80046D68` turns the clock into
a day number; the table it reads through `[r2+1320]` is at **`0x8017DC10`** in the RAM dump —
`[0, 366, 731, 1096]` (leap-cycle offsets) followed by `[0, 31, 59, …, 334]` (the month starts, so
`table[month + 3]` is January for month 1) and then 365:

```
y = (two-digit year < 0x50 ? 2000 : 1900) + year - 1980   ; 0x80046D98-0x80046DA4
day = (y >> 2)*1461 + table[y & 3] + table[month + 3] + day + fixup
fixup = month >= 3 && (y & 3) == 0 ? 1 : 0                ; 0x80046DC4 crorc + 0x80046DD0 beq
```

That is a continuous calendar: Jan 1 1980 is day 1, Mar 1 1980 is day 61, Jan 1 1984 is day 1462.

`0x80047194` then compares it with the day recorded at `history[0x0C]`:

```
800471a4  lbz   r0,[r31+0]   ; history[0] == 0 -> return immediately
800471b8  lhz   r11,[r31+12] ; the day last recorded
800471bc  subfc. r8,r11,r3   ; elapsed = today - recorded
800471c0  beq   0x8004728c   ; same day: nothing
800471d0  blt   cr1,0x80047204 ; under 364 days: walk them
800471f0  sthu  r0,[r4+2]    ; 364+, or the clock went backwards: clear slots 0x0E-0x5BA
80047278  sth   r3,[r31+12]  ; record today
80047288  bl    0x800469dc   ; flush block 3 (0x5F8, 0x5C0) + checksums
```

Each elapsed day zeroes its own 4-byte slot, `((recorded + n) % 364) * 4 + 0x0E`. The clock itself
comes from `0x800460A8`, which decodes `0x7d021ff9-0x7d021fff` with an arithmetic that is **not BCD**
(`0x59` decodes to 63, because of the `& 0x7e` mask), carries the over-range values, and lets the
history block's own time bytes refine seconds, minutes and hours.

Port: `port/src/nvram-settings.js` (`NVRAM_READS`, `readSettingsImage`, `SETTINGS_FIELDS`,
`SETTINGS_WORDS`, `unpackSettingsRecord`, `clockStopped`, `validateTimeFields`, `decodeRtcByte`,
`readClock`, `normalizeClock`, `dayNumber`, `DAY_TABLE`, `updateHistory`). `bootSequence` runs the
whole tree as step 3 and reports `detail: { bytes: 2264, fields: 37, timeValid, history: { day,
recorded, elapsed, cleared, flushed }, unported: [] }`. With steps 4 (§17) and 5 (§18) done the
sequence reports `stage: 'init-5-of-16'` and `complete: false` - false because step 5 declares part
of its own tree unported - and `next` points at `0x80002254 -> 0x8004E2D4`.

`complete` describes the steps that ran: it is true when no step leaves part of its own tree
unported. The eleven calls still missing from the boot are listed in `unported`.

### The loop is a sound-command queue

`0x8008A71C` pops one 32-bit word from a 32-slot ring (`head` at `+0x100`, `tail` at `+0x104`, slots
from `+0x80`, index masked with `& 31`) and hands it to `0x800146B4`, then advances `head`.
`0x800146B4` writes the word's four bytes to `0x7D030000-0x7D030003`, writes `0x10` to
`0x7D030007` (the sound interrupt) and waits for bit 0 of `0x7D030000` to clear, bounded by
`0x1F400` ticks. `0x7D030000-0x7D03000F` is the K056800's host port (`hornet.cpp` line 959), so the
boot's main loop is the sound command pump — and with an empty queue it is a two-instruction spin
that does nothing, which is what `probe19` watched for 60 s.

Port: `port/src/sound.js` (K056800 stub), `port/src/mainloop.js` (`dispatchQueue`, `soundCommand`,
`runFrame`) and `bootSequence` in `port/src/boot.js`, which runs `0x80002210`-`0x800022B0` and lists
the fifteen init calls it does not implement yet.

## 9. Reproducing

```
# identify the caller of udelay (reads the saved LR / r29 out of the delay frame)
mame.exe thrilldgkk -rompath roms -video none -sound none -nowindow \
  -seconds_to_run 20 -autoboot_script probe18.lua

# clear sysreg 2 bit 3 and watch the boot proceed
mame.exe thrilldgkk -rompath roms -video none -sound none -nowindow \
  -seconds_to_run 40 -autoboot_script probe19.lua

# same override, plus a census of the CG windows and the 2D chip
mame.exe thrilldgkk -rompath roms -video none -sound none -nowindow \
  -seconds_to_run 60 -autoboot_script probe20.lua

# values and PCs of the CG comm writes
mame.exe thrilldgkk -rompath roms -video none -sound none -nowindow \
  -seconds_to_run 45 -autoboot_script probe21.lua

# what runs after the wait: Timekeeper NVRAM reads and the words the gate compares
mame.exe thrilldgkk -rompath roms -nvram_directory /tmp/nvfresh -video none -sound none \
  -nowindow -seconds_to_run 18 -autoboot_script probe22.lua

# the caller of the wait routine, read off the stack during udelay (fresh nvram so the
# service path is taken, otherwise the boot skips it)
mame.exe thrilldgkk -rompath roms -nvram_directory /tmp/nv25 -video none -sound none \
  -nowindow -seconds_to_run 20 -autoboot_script probe25.lua
```

## 10. Limits

* Headless runs (`-video none`): that the boot reaches the main loop is measured, **that the game
  draws anything is not**. No screen output was inspected.
* The read-tap override is a test instrument, not a fix to MAME; MAME's own `thrilld` will still
  hang, and the game remains flagged `MACHINE_NOT_WORKING`.
* Which physical signal drives `IN2` bit 3 is not established; the software requirement on it is.

## 11. Fidelity check against MAME's own NVRAM and RAM (steps 1-3)

`tools/ghidra/scripts/nvram-oracle.mjs` compares the port with the machine rather than with our
notes. It takes an optional RAM dump path.

**Checksums: passes.** The Timekeeper image `nvram/thrilldgkk/m48t58` was written by the game
itself (`0x800469DC`), and an independent recompute of the three blocks in `timekeeper.js`
reproduces its three stored words exactly:

| block | offset / length | sum | complement | stored in the image |
|---|---|---|---|---|
| 1 | 0x20 / 56 | 0x03E7 | 0xFC18 | 0xFC18 |
| 2 | 0x58 / 1440 | 0x6D34 | 0x92CB | 0x92CB |
| 3 | 0x5F8 / 1472 | 0x0000 | 0xFFFF | 0xFFFF |

So `verifyTimekeeper` returns 0 on a real cabinet image as well as on the factory one, and the
gate at `0x80046754` accepts it. This is the first check of steps 1-3 that uses data no port code
produced.

**RTC decode: confirmed, quirk and all.** Re-disassembling `0x80046328` gives
`rlwinm 0x1f,0x1,0x1c` / `srwi 4` / two `addc` / `clrlwi 0x1c`, i.e. the decode really is
`2*(b>>4) + ((b>>1)&0x7e) + (b&0xf)` and it really is not BCD: the RTC holds BCD 20:55:08 and the
game decodes 20:57:12, and a BCD year of 26 decodes to 28. The port keeps the ROM's arithmetic,
and therefore the wrong clock.

**The unpack against RAM: still open.** `probe26`/`probe27` dump the PowerPC's 4 MB of work RAM
after boot (MAME maps it at 0x00000000; the port addresses the same memory at 0x80000000+offset).
The record copy is at 0x802FDD94, but the 0x120 bytes at `[r2+4]` are all zero, so either that
copy is not the `[r2+1316]` live record or the unpack writes somewhere else. Settling it needs the
store addresses of `0x800474B8`, not another dump.

**MAME boots this game.** With no ROM patch and with a read tap that provably never altered a
value (`forced=0`), the CPU is inside `udelay` at frame 300 (`pc=8000AA28`) and has reached the
post-init queue loop by frame 597 (`pc=800022B4`). The ~10 s spent in the port-2 poll is the
machine's own delay. So an earlier claim in this document, that MAME never leaves `udelay` (§3),
is wrong - and `probe19`'s tap fired at most nine times in 1200 frames, far too few for a 16 ms
poll loop, so its `forced` count was not measuring the poll.

**Which bit the poll tests: bit 3, settled.** Decoded from the words in `dumps/ram.bin` at
0x800A7140 and 0x800A7158 rather than from the mnemonics:

| address | word | decode | meaning |
|---|---|---|---|
| 800A7138 | 5484E73E | `rlwinm r4,r4,0x1c,0x1c,0x1f` | byte bits 0-3 -> CR7 LT,GT,EQ,SO |
| 800A713C | 7C801120 | `mtcrf 1,r4` | CRM bit 7 selects CR7 |
| 800A7140 | 409F001C | `bc 4,31` | BO=00100: branch if CR[BI]==0, BI=31 = CR7.SO -> leaves |
| 800A7158 | 419FFFEC | `bc 12,31` | BO=01100: branch if CR[BI]==1, BI=31 = CR7.SO -> waits |

So the loop waits while the byte's **bit 3** is set. The port's earlier transcription tested bit 0,
and the stub answered 0xFE (bit 0 clear, bit 3 set), so the pair agreed with each other and with
nothing else. Both now use `SYSREG_PORT2_READY_BIT = 0x08`: the stub answers `0xFF & ~0x08` = 0xF7
and `waitFor2dReady` tests the same constant.

MAME's `IN2` leaves bit 3 set and still progresses, which this routine does not explain; the stub
byte is therefore a port decision, recorded as such in `sysreg.js`.

**The CG board's known stall.** MAME's driver source notes that board revisions of this family
stall with `0x780c0003` "not returning how the game expected (checks against bit 7 and/or bit 6)",
and lists three ROM patches. Those addresses (`0x80002540`, `0x80008A70`, `0x80040A88`) do not
land in comm code here, so they are not for `thrilldgkk` - the note describes the family, not this
set.

**The CG board is not stalled - see §12.** The `probe.lua` snapshots that showed empty SHARC
program space were taken before the boot releases the CG board; `probe28` shows the program
arriving at ~frame 700 and the DSP executing by frame 1000. What is still missing for a frame is
that the PPC never sends the CG board any work after boot, not that the DSP has nothing to run.

## 12. The CG board does boot (probes 28-30)

The earlier reading - "SHARC program space is zero in every dump, so the CG board has no program" -
was a sampling artefact. `probe.lua` took its three snapshots at periodic calls 60, 240 and 700,
and the PowerPC only leaves the port-2 poll at about frame 597, so the first two snapshots were
taken while the DSP was still held in reset and the third was on the boundary. Sampling later:

| probe | frame | dsp1 PC | PCSTKP | MODE1 | IMASK | program words non-zero |
|---|---|---|---|---|---|---|
| 28 | 400 | 20004 | 0 | 0000 | 0003 | 0 |
| 28 | 700 | 2003C | 0 | 1000 | 0183 | 13488 |
| 28 | 1000 | 20815 | 2 | 1000 | 0183 | 13488 |
| 28 | 1500 | 2003C | 0 | 1000 | 0183 | 13810 |
| 29 | 1000 | dump saved (does not disassemble - see below) | - | 1000 | 0183 | 14290 (of 32768) |

So the DSP is released between frames 400 and 700, receives a full program, and is executing by
frame 1000 (PC `0x20815` with a two-deep call stack, interrupts unmasked: `IMASK=0x0183`,
`MODE1=0x1000`). `probe29` saved that program to `dumps/p29_prog.bin`, 64 KB from `0x20000`.

**That file is unusable as code, and the row above means only that a dump was taken.** Measured with
MAME's own `unidasm -arch sharc` in all five plausible word layouts (8 bytes as dumped, 6 bytes with
either pad half dropped, and both byte-swapped): 4,787 of the 8,192 words decode as `NOP` and 1,682 do
not decode at all, and the `0x20086` window - `R1 = DM(0x00,I0)` / `R1 = BTGL R1 BY 7` /
`DM(I0,M0) = R1` - comes out as `??? (COMPUTE)`. It is the packing `probe198` flagged: a `read_range`
dump packs differently from a word-wise `read_u64`. **The only verified disassembly of this program is
`probe199`'s page, `0x20000`-`0x203FF`, read word by word** - its `0x20086`-`0x20095` link test is the
mirror of the PowerPC's `0x80004590` exchange, which is what makes the decode trustworthy. Any image
work starts from a re-dump in that format; the 64 KB file stays as raw evidence, not as code.

**Where the program comes from.** `adsp21062_device::device_reset()` in BOOT_MODE_EPROM (the mode
`hornet_state::hornet` selects) starts DMA channel 6 immediately:

```
int_index = 0x20000   int_count = 0x100     // destination: program RAM
ext_index = 0x400000  ext_count = 0x600     // source: external memory
control   = 0x2a1                            // 16/48 packing
sharc_dma_exec(6); dma_op(6);
```

`0x0400000` in `hornet_state::sharc_map` is the CG shared RAM that the PowerPC reaches at
`0x78000000-0x7800FFFF`, so the DSP's first 256 words are meant to come from memory the host
filled. The host controls the DSP through the comm register at `0x780C0000-3`
(`konppc_device::cgboard_dsp_comm_w_ppc`):

| comm bit | effect |
|---|---|
| 24 | shared-RAM bank select |
| 22 | `m_enable_3d` |
| 28 | 1 = release DSP reset, 0 = hold in reset |
| 25 / 26 | assert DSP IRQ0 / IRQ1 |
| 29 | PCI bridge register |
| 31 | sets `m_dsp_state |= 0x10` |

and reads return `m_dsp_comm_sharc[offset] | (m_dsp_state << 16)`, i.e. a status byte in bits 16-23.
The 7 comm writes the boot makes are this register - the release is among them.

**Where the rest of the program comes from: measured (probe227).** The bootstrap's own code says it.
`0x20007`-`0x20017` is a loader: `I1 = 0x00400000` - the shared RAM behind the host's `0x78000000`
window - then three halfwords read as a header (destination program address into `R8`, word count
into `R4`), two more halfwords per instruction assembled through `PX1`/`PX2` and stored with
`PM(I15, M9) = PX`, ending in `JUMP (M8, I15)` to the entry it just loaded. The register trace
agrees: while the image grows the DSP's `I1` runs `0x400000` -> `0x407743` and `I15` `0x20040` ->
`0x25000`. So the host authors the first `0x100` words and **stages the rest in shared RAM for the
DSP to copy into its own program memory**; the banked CG ROM at `0x3600000` is not involved, and the
earlier candidate for that route is ruled out by the loader's own constant.

That also settles what "the program" is, because the window holds two different images. probe227
dumped `0x20000`-`0x2FFFF` word by word (`probe199`'s method) at four frames:

| frame | nonzero words | what is in the window |
|---|---|---|
| 490 | 1,627 | the loader: link test at `0x20086`, checksum at `0x20096`, pages `0x28000`/`0x28400` |
| 560 | 21,104 | the application, copied over it: `0x20086` is now `0x60FE08000000` |
| 700 | 35,230 | application, `0x2B400`-`0x2C400` filled in |
| 2000 | 40,514 | settled |

The loader's destination starts at `0x20040`, which is exactly why the link test disappears: the
application is copied over the bootstrap's own upper half. `probe199`'s page is the verified decode
of the loader stage; the application stage is verified by the same method (probe227) from frame 560
on, and `probe29`'s 64 KB dump was neither - a `read_range` snapshot at frame 1000 that does not
decode at all (§12, opening).

The entry at `0x2004F` additionally programs DMA channel 6 (`DM(0x40)`=`0x100`, `0x41`=1,
`0x42`=`0x280`; `DM(0x45)`=`0x00400600`, `0x46`=1, `0x47`=`0xF00`) and raises `IMASK = 0x10000`. The
program copy is the loop above, not that transfer; what the transfer moves is not established.

**What the host does after boot.** Nothing reaches the CG board: over frames 800-1000 there were
0 shared reads, 0 shared writes and 0 comm reads, against 7 comm writes total (all at boot). The
PowerPC is not idle though - `MSR=0x00008000` (external interrupts enabled), `SRR0=0x8007E16C`
(its last interrupt return address), and 16 of 51 PC samples fell in code at `0x802000`,
`0x806000`, `0x80C000` and `0x87E000`, the other 35 in the `0x8008A71C` queue loop. So it runs
interrupt work and returns to the loop, but never produces a display list.

**What a first frame needs.** In order:

1. ~~Find why no work is queued for the CG board.~~ **Answered in §13:** neither credit state nor
   the CG handshake. The host never reads its inputs at all, so a coin cannot change anything, and
   the frame path that would build a display list never runs. Next porting target is the input
   polling path at `0x800A7E54`.
2. ~~Model the CG window in the port.~~ **Done:** `port/src/cgboard.js` implements the two
   0x4000-word banks, the mem_mask-dependent comm handler (bank bit 24, reset bit 28, 3D enable
   bit 22, IRQ0/1 bits 25/26, status in bits 16-23), the assert-only IRQ behaviour and the DSP's
   opposite-bank halfword view, all transcribed from `konppc.cpp`. It is wired into the bus map in
   `sysreg.js`, so `0x78000000-0x7800FFFF` and `0x780C0000-0x780C0003` now answer.
3. Run the SHARC. The EPROM boot DMA plus the interpreter is the smallest thing that can execute
   the program, but the image comes first: `dumps/p29_prog.bin` does not disassemble (§12), so a
   word-wise dump in `probe199`'s format is the starting point and its `0x20000`-`0x203FF` page is
   the check. Without the interpreter the geometry stage cannot be reproduced even once the host
   starts sending work.

## 13. Why the CG board never gets work: the coin experiment (probes 31-39)

**Question.** §12 left two candidates for the missing display list: the game is waiting for
credit/attract state, or the display-list producer is simply not reached. The answer is neither,
and the two are not even the right pair: the host never reads its own inputs, so a coin cannot
change anything, and the display-list code sits downstream of a frame path that is not running.

**Method.** The inputs cannot be driven through MAME's ioport API. `probe32` shows why: a Lua
`port:write(0x7F)` on `:IN2` returns success and an immediate `read()` still yields `0xFF`, because
MAME recomputes every port from the natural input state at the start of each frame. So the value
has to be forced on the bus, like `probe27` forced the port-2 line. The addresses are read off the
driver, not guessed - `hornet_map` sends `0x7D000000-0x7D00FFFF` to a byte-wide `sysreg_r(offset)`
that dispatches 0 -> IN0, 1 -> IN1, 2 -> IN2, 3 -> status, 4 -> DSW:

* `0x7D000002` = IN2: `0x80` Coin 1, `0x20` Service 1, `0x10` Service mode (thrilld_gp also has
  `0x40` Coin 2 and `0x08` Service 2)
* `0x7D000000` = IN0: `0x80` 1 Player Start, `0x40` Shift Up, `0x20` Shift Down

`probe33` then holds Coin 1 for 60 frames at frame 1200, presses Start at 1300 and again at 1500,
and holds Service mode at 2400, over 6000 frames (100 s) - long enough for attract to cycle.

**Result: the inputs were never read.** No shared-RAM write appeared, and the reason is upstream of
that:

| measurement over 6000 frames | value |
| --- | --- |
| reads in the I/O window `0x7D0000xx` | 8: offset `+00` (IN1) seven times, `+04` (DSW, `0x3F`) once |
| reads of `0x7D000002` (IN2, coin/service) | **0** - so the forcing code never fired either |
| host shared-RAM reads / writes | 0 / 0 |
| host comm reads / writes | 0 / 7 (all of them during boot) |
| K001604 register / palette / tile writes | 24 / 0 / 4096 - the boot's screen clear, unchanged at 100 s |

So the gate is not credit state: a credit is never sampled. It is not the display-list code
either, because the 2D renderer is equally untouched after the boot - if only the 3D producer were
missing, the game would still be drawing attract screens through K001604.

**What the machine does instead.** `0x800022B0` is `bl 0x8008A71C; b 0x800022B0`, and
`0x8008A71C` is a message-queue dispatcher: `base=[r2+4]`, head `[base+0x100]`, tail
`[base+0x104]`, entries `[base+0x80+(head&31)*4]`, dispatch through `0x800146B4`, and return when
head >= tail. `probe37/38` read that queue through the CPU's space and it does move - 0 -> 1 -> 2
-> 4 at frames 659/843/881, then 5, 6, 7, 8, 12, 16, 20 between frames 2503 and 2783, 120 moves by
frame 3000. The messages are dominated by a repeating `04000000 05000000 08010000 0A000000` /
`06000000 07000000 08010000 0A000000` pattern, i.e. a slow idle-ish cycle, not a frame loop: about
three messages a second, no input polling, no rendering.

**Correction - do not trust RAM write taps on this driver.** `probe34` and `probe36` reported
exactly zero work-RAM stores and zero I/O traffic after frame 600, which was too clean to be true.
It is not: `hornet_state::drivers_init` calls
`m_maincpu->ppcdrc_add_fastram(0x00000000, 0x003fffff, false, m_workram)`, and DRC fast RAM is
compiled inline, bypassing address-space taps. Independent proof: RAM dumps 2200 frames apart
(`dumps/ram37a.bin` at 1200, `ram37b.bin` at 3400) differ in 20,063 bytes. Read state through the
space (`sp:read_u32`, `read_range`) or dump and compare; taps are only reliable on device-mapped
regions here, which is why the shared-RAM and comm measurements above still stand (that is why
they are quoted as taps - `0x78000000` and `0x780C0000` are konppc, not fastram).

**Where the interrupt path goes.** The handler installed at `0x80000500` saves context, reads DCR
`0x40` (the 403GA external interrupt status register) and dispatches on it:

* bit 4 (`0x10`) -> `0x8000202C`, which increments a counter at `[r31+48]` and calls `0x80006720`
* bit 22 (`0x04000000`) -> `0x800A7E54`, the JVS link's serial **transmit** interrupt. §15
  identifies it from the image and shows that the `0x7D00xxxx` read it makes is the JVSTXEN
  strap, not a coin line
* bit 20 (`0x00100000`) -> `0x800A7F44`
* anything else -> `0x80000594`, which is `b 0x80000594`, an infinite self-branch

After the boot, the `0x7D010000` write window stays at its boot total (396,925 writes), so the
input-polling branch is not taken - consistent with the coin line never being read.

**Open at the time.** Shared RAM appeared to grow from 6,535 to 15,006 non-zero words between frames
1200 and 3400 while neither tap recorded a write, and the DSP's PC read a constant `0x2003C` - so
it looked like the DSP might be filling shared RAM alone by DMA. **§14 settles this: it does not.**
The growth is not growth, DMA is essentially idle, and both sides write their own half.

**Next.** Port `0x800A7E54` (the input poll) and identify which interrupt is supposed to invoke it.
**Done in §15: the interrupt is EXISR bit 22, the SPU transmit interrupt, and the routine never
reads the coin line.**

## 14. Who writes CG shared RAM: DMA ruled out, both sides write (probes 40-46)

**The puzzle.** Between frames 1200 and 3400 the host-visible window went from 6,535 to 15,006
non-zero words while the host write tap and the DSP data-space write tap both read exactly zero.
Two candidate answers: the DSP fills shared RAM by its own DMA, or the counters are lying.

**1. There is no growth - the window alternates.** Counting non-zero host words every 25 frames
(`probe40`, `probe41`) gives a two-state cycle, not accumulation:

```
f=625  4379      f=675 15023     f=725  4379     f=775 15023     f=825 4379
f=1000 15126     f=1025 6599     f=1050 15124    f=1075 6500    f=1125 15070
```

The two dumps behind the original "growth" simply landed in opposite phases. Meanwhile the DSP's
PC is not frozen at all - `probe40` sees `pcChanges` climbing steadily through `0x20815`, `0x22335`,
`0x22447`, `0x22467`, so the DSP core is executing.

**2. Both halves of the array are rewritten, so both sides write.** konppc gives the two sides
disjoint halves by construction (`konppc.cpp`):

```
host read/write:  m_dsp_shared_ram[offset + bank * DSP_BANK_SIZE_WORD]
dsp  read/write:  m_dsp_shared_ram[(offset >> 1) + ((bank ^ 1) * DSP_BANK_SIZE_WORD)]
```

With `probe43` dumping both windows at frames 1200 and 3400:

| window | words | differing between f1200 and f3400 |
| --- | --- | --- |
| host `0x78000000` (one bank) | 16,384 | 10,261 |
| DSP data `0x400000` (`bank ^ 1`) | 16,384 | 10,425 |

Each half can only be written by its own side, so **the host is writing shared RAM too**, and the
DSP writes its half. The conclusion holds whatever the bank bit is, because the halves never
overlap. Supporting detail: the host half is 60% half-equal words at f1200 (`F5D9F5D9`,
`01000100`-style values) and 9% at f3400, which is the signature of a 32-bit fill/clear followed by
structured data - a host-side buffer rebuild, not a DSP transfer.

**3. DMA is essentially idle, and would not explain the host half anyway.** In `sharc.cpp` the DMA
engine copies through the data space, not around it:

```cpp
uint32_t data = dm_read32(src);
dm_write32(dst, data);          // -> m_data.write_dword(address, data)
```

so a DMA transfer is addressed exactly like a CPU store and lands in the DSP's own half, the
`bank ^ 1` one. It cannot touch the host's half. And the controller is not running: `IOP 0x37`
returns `m_core->dma_status` (one bit per channel, channels 6/7 being the external-port ones armed
by `IOP 0x1c`/`0x1d`), and sampled every frame for 1,500+ frames it read `0x0000` in every sample
but one:

* `f=1129 dma_status = 0x0080` - channel 7 busy for at most one frame, once in 25 s.
* writes to the DMA register block (`IOP 0x18-0x1f`, `0x40-0x4f`) were not observed at all, so the
  arm-writes are not visible to a data-space tap (the tap is blind, not the DMA absent).

A controller that moves a few thousand words every 25-50 frames would show busy far more often than
one sample in 1,500, so DMA is ruled out as the recurring writer.

**4. The taps are blind on this machine, so no counter here proves absence.** `probe44` shows Lua
space writes work - `0x12345678` written to `0x78000000` reads back correctly - yet a write tap on
that same range counted 0 for that write, and counts 0 for the CPU writes that demonstrably happen
(the content changes). This is the same class of blindness as the `ppcdrc_add_fastram` case in §13,
where 4 MB of RAM changed 20,063 bytes between dumps while the tap reported zero stores.

**Correction to §12 and §13.** "The host never sends the CG board work" is wrong. It was inferred
from counters that are blind here. The host's bank of shared RAM is rewritten every 25-50 frames,
and the earlier "0 shared writes over frames 800-1000" contradicts the measured content. What
remains true is the part measured by content and by the I/O window: the coin line is never read
(0 reads of `0x7D000002` in 6,000 frames), the 2D chip is untouched after the boot clear, and the
frame queue is fed only a few messages a second.

**What this changes for the port.** The host does produce shared-RAM traffic, so `cgboard.js` needs
the *write* path to be first-class, not just the read path. And bank bit 24 is never set in this
set - the boot's seven comm writes carry `0x0000`, `0x0001`, `0x0003` in bits 16-23, with bit 24
clear - so the double-buffered bank never flips and the DSP works in the bank the host is not
reading. The model keeps the `bank ^ 1` inversion (it is what konppc does) but a thrilld first
frame can assume `bank == 0` throughout.

## 15. What 0x800A7E54 is: the JVS serial-transmit interrupt, not the coin poll

§13 called the `0x04000000` branch "the input-polling path ... the one place the coin line is
read". Both halves of that are wrong, and the image says so at the routine's own entry.

**1. Each handler masks the bit that reached it.** 0x80000500 dispatches on EXISR (DCR 0x40) in the
order `andi. 0x10` (EXT0 -> 0x8000202C), `andis. 0x400` (`0x04000000` -> 0x800A7E54), `andis. 0x10`
(`0x00100000` -> 0x800A7F44), `b 0x80000594` (an infinite self-branch). The first thing each of the
two linked routines does is clear exactly that bit from EXIER (DCR 0x42):

| routine | entry | mask | helper |
| --- | --- | --- | --- |
| 0x800A7E54 | `lis r3,0x400` at 0x800A7E6C | `0x04000000` | `bl 0x800A8338` at 0x800A7E70 |
| 0x800A7F44 | `lis r3,0x10` at 0x800A7F60 | `0x00100000` | `bl 0x800A8338` at 0x800A7F64 |

0x800A8338 is `mfdcr r3,0x42; andc r3,r3,r31; mtdcr 0x42,r3` - `EXIER &= ~mask`. Its twin 0x800A8398
is the same with `or`, and 0x800A7F44 ends by enabling `0x04000000` with it (`lis r3,0x400` at
0x800A7FBC), i.e. the DMA handler hands over to the transmit handler.

**2. Those bit numbers are the 4xx interrupt map's.** From `ppccom.h`:

```
#define PPC4XX_IRQ_BIT_SPUR   (0x80000000 >> 4)   // 0x08000000  serial receive
#define PPC4XX_IRQ_BIT_SPUT   (0x80000000 >> 5)   // 0x04000000  serial transmit
#define PPC4XX_IRQ_BIT_DMA3   (0x80000000 >> 11)  // 0x00100000  DMA channel 3
#define PPC4XX_IRQ_BIT_EXT0   (0x80000000 >> 27)  // 0x00000010  IRQ0 pin
```

`hornet_map` has no device at `0x40000000` because the serial port is *inside* the CPU:
`ppccom.cpp` maps `map(0x40000000, 0x4000000f).rw(ppc4xx_spu_r, ppc4xx_spu_w)`. That is exactly what
0x800A7E54 addresses - `lis r4,0x4000; addic r29,r4,0xffffffc0` (0x800A7E78/0x800A7E88) makes
`[r29+64]` the line status, `+71` the receive command and `+72` the transmit command - and
`hornet.cpp` runs the JVS link over that port:

```cpp
m_jvs_host->output_callback().set([this](uint8_t c) { m_maincpu->ppc4xx_spu_receive_byte(c); });
m_maincpu->ppc4xx_spu_set_tx_handler(write8smo_delegate(*this, FUNC(hornet_state::jamma_jvs_w)));
```

**So 0x800A7E54 is invoked by the external interrupt (vector 0x500) for EXISR bit 22 = SPUT**, the
serial port's transmit interrupt, which `ppc4xx_spu_update_irq_states` asserts from
`(TX_COMMAND & 0x60) == 0x20 && (LINE_STATUS & 0x04)` or `(TX_COMMAND & 0x10) && (LINE_STATUS &
0x02)` - the transmitter has emptied.

**3. The transaction it belongs to.** Four routines bracket a transaction:

| routine | role |
| --- | --- |
| 0x800A8140 | arm: `DMASR = 0x00111010`, `DMADA3 = (block+0x1b) & 0x7ffffff0`, `DMACT3 = length`, `TX_COMMAND = 0xF0`, `EXIER \|= DMA3`, state 1, then `DMACR3 = 0xFFFFD380` last - CE starts the channel |
| 0x800A7F44 | DMA3 done: reads `DMASR`, state 2, `EXIER \|= SPUT` |
| 0x800A7E54 | transmitted: `TX_COMMAND = 0`, JVSTXEN off, `DMADA3 = same buffer`, `DMACT3 = 0x200`, `DMACR3 = 0xFFFFB380`, `RX_COMMAND = 0xE0`, state 3 |
| 0x800A7FF0 | the other end: state 0, `RX_COMMAND = 0`, `DMACR3 = 0`, then `or r9,r9,r10` at 0x800A8054 **sets** JVSTXEN and writes System Register 0, and line-status errors are cleared by writing `0xF8` |

The state block is `[r2+0xd04]` (`lwz r28,0xd04(r2)` at 0x800A7E74, and the same displacement at
0x800A7B64, 0x800A7CE8, 0x800A7F68, 0x800A8000, 0x800A8164, 0x800A826C): `+0` state, `+4`
transmit-stage error, `+8` DMA-stage error, buffer at `+0x10` - both routines compute
`(block + 0x1b) & 0x7ffffff0`, which rounds 0x1b *down* to the aligned word, and the mask also drops
bit 31.

**The guards, and where each failure lands.** Neither handler returns early: every check only
stores `-1` and execution carries on, so the routine still performs its register writes and its
return value (r31 in 0x800A7F44, r30 in 0x800A7E54) is the only report.

0x800A7F44 needs `state == 1`, `DMASR` bit 28 set and `DMASR & 0x00110010 == 0`; all three failures
store at **block+8**, the DMA-stage slot:

```
800a7f58  bl 0x80001358        ; r30 = DMASR (DCR 0xe0)
800a7f6c  mtcrf 0x80,r30       ; CR7.LT/GT/EQ/SO <- DMASR bits 31,30,29,28
800a7f74  lis r4,0x110         ; 0x00110000
800a7f78  cmpwi cr1,r0,1       ; r0 = [block+0], the state
800a7f7c  addic r0,r4,0x10     ; 0x00110010
800a7f80  and r0,r30,r0        ; the error bits
800a7f88  beq cr1,0x800a7f94   ; state == 1 -> skip the store
800a7f90  stw r31,[r29+8]      ; [block+8] = -1
800a7f94  bso 0x800a7fa0       ; SO set (bit 28) -> skip the store
800a7f9c  stw r31,[r29+8]      ; [block+8] = -1
800a7fa4  beq 0x800a7fb0       ; no error bits -> skip the store
800a7fac  stw r31,[r29+8]      ; [block+8] = -1
800a7fb8  stw r0,[r29+0]       ; state = 2
```

The bit-28 test reads backwards at first glance: `mtcrf 0x80` copies DMASR's top four bits into CR7,
so `bso` branches when bit 28 (`0x10000000`) **is** set and jumps *over* the error store. Bit 28 is
channel 3's terminal count (`bitmask = 0x11 << (27 - 3)` in `ppc4xx_dma_update_irq_states`), so what
the code records is the *absence* of "transfer complete". The write that follows is
`mtdcr 0xe0, 0x1000` - bit 12, outside DMASR's writable mask `0xfff80070` - so it clears nothing and
the terminal-count bit stays set, which is what let §16 use EXISR's DMA3 bit as a per-frame witness.

0x800A7E54 needs `state == 2` and `(LINE_STATUS & 6) == 6`; both failures store at **block+4**, the
transmit-stage slot:

```
800a7e84  cmpwi r0,2               ; r0 = [block+0], the state
800a7ea4  beq 0x800a7eb0           ; state == 2 -> skip the store
800a7eac  stw r30,[r28+4]          ; [block+4] = -1
800a7eb0  lbz r0,[r29+64]          ; 0x40000000, SPU line status
800a7eb8  rlwinm r0,r0,0,0x1d,0x1e ; keep bits 1-2
800a7ebc  cmplwi cr1,r0,6
800a7ec0  beq cr1,0x800a7ecc       ; both set -> skip the store
800a7ec8  stw r30,[r28+4]          ; [block+4] = -1
```

`0x06` is `ppc4xx_spu_callback`'s "byte loaded into the shift register, shift register empty" pair
(0x04 and 0x02), i.e. the transmitter really has drained - which is why the DMA handler hands the
last step to this interrupt instead of finishing the job itself.

0x800A7E54 enables no interrupt of its own, so the reply - a DMA of `0x200` bytes into the same
buffer - is collected by polling state 3. That is why the dispatcher has no fourth handler, and why
"state 3" is the only state the port cannot drive by interrupt alone.

**4. It never reads the coin line.** The single port read is `lbz -0x2F7E(r5)` with `r5 = 0x7D002F80`
(0x800A7ED4), i.e. I/O port 2, and only `andi. r5,r5,0x3` survives: bits 0-1 choose which bit of
System Register 0 is JVSTXEN (`r9 = 0x10` when `IN2 & 3`, else `0x08`), and 0x800A7EE8/0x800A7EF0
write `shadow & ~bit` to 0x7D010003. `hornet.cpp`'s `sysreg_w` case 3 documents the same strap, and
IN2's coin line is 0x80 - four bits above anything this routine tests. `probe33` measured 0 reads of
`0x7D000002` in 6,000 frames, so this routine did not even run in that window: what is missing is
upstream of it (whatever calls 0x800A8140 or 0x800A7FF0), not the coin line.

**What the port kept: the identification, not a device model.** A first revision of this section
came with `port/src/jvs.js` - the SPU register file, EXISR/EXIER, DMA channel 3, the three
transaction routines and 59 assertions. §16 measured the game touching none of it, so that module
was deleted: nothing in the port could reach it, and the assertions only compared the model with
its own transcription. `sysreg.js` now carries a comment naming `0x40000000-0x4000000F` as the
unmodelled SPU, so an access still fails loudly instead of landing in a model nothing calls. This
section is the record of what to build if traffic ever appears - and the transaction routines are
listed above register for register, so rebuilding them against observed traffic is cheap. Not
established either way: 0x800A7CE4, the frame builder with the 0xD0/0xE0 byte stuffing that
supplies the length 0x800A8140 hands to the DMA, and 0x8000202C (EXT0).

**Measured in §16: the game never calls either of them.** The link is idle for the same upstream
reason the frame queue is, and the emulator's SPU is not the blocker.

## 16. Measured: the JVS link is never used (probes 47-49)

The question §15 left open: does the game ever call `0x800A8140` (arm a transmit) or `0x800A7FF0`
(reset the link and set JVSTXEN)? Answer: **no**, and four independent witnesses agree over 4,800
frames (`probe47`) plus 2,400 more (`probe49`), counting from power-on so the boot is included.

| witness | what it would catch | measured |
| --- | --- | --- |
| tap on the SPU window `0x40000000-0x4000000F` | `0x800A8140` writes `TX_COMMAND = 0xF0` at `+8`; `0x800A7E54` reads `+0` and writes `+7`/`+8`; `0x800A7FF0` writes `+7` | **0 reads, 0 writes** |
| tap on `0x7D010003` (System Register 0) | `0x800A7FF0` writes it unconditionally (`or r9,r9,r10` at 0x800A8054, `stb r8,[r7-12141]` at 0x800A8060), and so does `0x800A7E54` | **0 writes**, while the same `0x7D010000` window took **395,153** writes (the watchdog, `+6`) - so the tap is live and offset 3 is silent |
| EXISR, DCR `0x40` (`cpu.state["EXISR"]`) | DMA3 (`0x00100000`) is level-driven by `DMACR3.CIE && (DMASR & 0x11000000)`, MAME's `ppc4xx_dma_exec` really runs on a DMACR write with CE, and the handler's DMASR write (`0x1000`) cannot clear bit 28 (outside the writable mask `0xfff80070`) - so one armed transfer latches it for good | **0x00000000** in every frame |
| EXIER, DCR `0x42` | the driver enables DMA3 (`0x00100000`) before the transfer and SPUT (`0x04000000`) after it | **0x00000010** (EXT0, the vblank pin) from f590 onwards, nothing else |

**"No taps" means "no traffic" here, because the window is mapped.** Read through the CPU, the SPU
answers as `ppc4xx_spu_r` should: `0x40000000` = `0x06` (line status), `0x40000007`/`08`/`09` =
`0x00`, and `0x4000000A` = `0xFF` - the sentinel for an index past the last register of
`m_spu.regs`. Unmapped space reads `0x00` in this build (`0x50000000`), and so does `0x4000xxxx`
outside the 16-byte window. A write through `0x40000111` does not show up at `0x00000111`, so the
window is not work RAM behind a different address bit either. The `0xFF` that `probe48` read back
after writing `0x5A` to `0x4000000A` was that sentinel, not a dead bus - a bad choice of scratch
offset, which `probe49`'s alias test cleared up.

**What the un-reached code is.** `0x800A8140` has exactly four call sites, all inside one routine
(0x800A7908, 0x800A7928, 0x800A79FC, 0x800A7A30):

```
800a7908  bl 0x800a8140        ; arm
800a790c  li r3,0x2710
800a7910  bl 0x8000a9d4        ; udelay(10000) - 10 ms for the frame to go out
800a7914  li r3,0x0
800a7918  bl 0x800a7fec        ; wait for the reply
...
800a7958  li r3,0x186a0        ; 100 ms
800a7960  stb r29,[r31-12138]  ; 0x7D010006, the watchdog
800a7970  cmpwi r28,0x14       ; twenty times -> ~2 s of link settling
```

That is a link-up handshake, not per-frame traffic. It is reached from `0x800A7B0C`, inside the
driver's service function (`0x800A7AFC`-`0x800A7B50`, which also calls `0x800A8204` and the poll at
`0x800A7B64`). `0x800A7FF0` has no direct call site at all, so it is reached through a pointer.
Nothing on the idle path leads there: the queue dispatcher (`0x8008A71C`) feeds only the sound chip
(`0x800146B4`), and the busy external interrupt is the vblank pin, whose handler is `0x8000202C`.

**So the link is idle for the same upstream reason as the frame queue** - the game never reaches the
init/loop code that would start it - and *not* because MAME cannot do JVS: `ppc4xx_spu_*` is
implemented, `hornet` sets the serial clock to 7.3728 MHz for 115200 baud, the window decodes, and
a DMACR write would run the channel. The emulator is not the thing that is missing; the game is
parked before it gets there.

**Caveat.** `emu.register_periodic` turns out to fire once per frame, not sub-frame, so the PC
samples cannot rule out a routine that runs and returns inside one frame - three samples did land
at `0x800A892C` at frame 216, outside the driver body (`0x800A7B00`-`0x800A83C4`). The conclusion
rests on the taps and EXISR/EXIER, which are edge- or level-triggered counters and cannot miss a
short access. `emu.register_stop` does not run under `-seconds_to_run` on this build, so `probe47`'s
and `probe49`'s final dumps (per-offset sysreg histograms) never printed; the per-600-frame reports
carry the numbers above.

## 17. The sound-control ramp: 0x80002238 -> 0x8008A78C

The fourth of the boot's init calls, and the first one in the sequence that drives a device instead
of RAM. It is a volume ramp written as a pulse train against a register `hornet.cpp` does not act
on at all.

### The register

`sysreg_w` case 5, `0x7D010005` — the Sound Control Register, two channels of four lines each:

```
0x80 MODE1   0x40 MUTE1   0x20 DEEN1   0x10 ATCK1
0x08 MODE0   0x04 MUTE0   0x02 DEEN0   0x01 ATCK0
```

The driver's case logs the byte and returns (`LOGSYSREG("Sound control register = %02X")`), because
what it drives is analog: the volume is stepped by *pulsing* the attack lines, so the software's
whole interaction with it is N writes and N waits. That is what makes this routine portable at
all: the observable behaviour is the traffic and the timing, not a state machine.

### The two pulse primitives

`0x8008A3C4` and `0x8008A42C` are the same seven instructions with different constants — three
writes to the register with `udelay(15)` between them:

```
8008a3d8  addic r31,r0,0x2f70    ; r0 = 0x7d010000, so r31 = 0x7d012f70
8008a3dc  li    r30,0x44         ; MUTE1|MUTE0
8008a3e0  stb   r30,[r31-12139]  ; 0x7d010005 = 0x44
8008a3e4  li    r3,0xf
8008a3e8  bl    0x8000a9d4       ; udelay(15)
8008a3ec  li    r0,0x55          ; the mutes plus ATCK1|ATCK0
8008a3f0  stb   r0,[r31-12139]   ; 0x7d010005 = 0x55
8008a3f4  li    r3,0xf / bl udelay(15)
8008a3fc  stb   r30,[r31-12139]  ; and back to 0x44
```

`0x8008A3C4` writes `0x44, 0x55, 0x44` — attack pulsed with both channels muted. `0x8008A42C`
(`0x8008a438-0x8008a46c`) writes `0x00, 0x11, 0x00` — the same pulse with the mutes released. Two
directions of one ramp, one pulse per volume step.

### The ramp: 0x8008A528

The level is a pulse count, through a 32-entry table:

```
8008a52c  lwz   r30,[r2+2912]   ; pointer to the level word
8008a534  lwz   r28,[r30+0]     ; current level
8008a538  addi  r29,r3,0        ; target, the routine's argument
8008a550  ble   0x8008a598      ; target >= current -> the rising branch
8008a554  lbzx  r4,r27,r28      ; table[current]
8008a558  lbzx  r5,r27,r29      ; table[target]
8008a55c  subfc r4,r5,r4        ; pulses = table[current] - table[target]
8008a568  bl    0x8008a3c4      ; one falling pulse, once per count
8008a584  stw   r29,[r30+0]     ; the new level, stored even when the count was 0
```

The rising branch is the mirror with `0x8008A42C` and `table[target] - table[current]`.

### The call itself: 0x8008A78C

```
8008a7ac  stb  r31,[r30+19]    ; [global+0x13] = 0
8008a7a8  lwz  r3,[r2+2912]
8008a7b4  stw  r31,[r3+0]      ; level = 0
8008a7b8  bl   0x8008a3c4      ; 64 times: `cmpwi r29,0x40` / `blt` at 0x8008a7c0
8008a7cc  bl   0x8008a528      ; ramp to r3, saved by `stw r3,[r1+64]` at 0x8008a7a0
8008a7d0  stw  r31,[r30+260]   ; queue tail = 0  ([global+0x104])
8008a7d4  stw  r31,[r30+256]   ; queue head = 0  ([global+0x100])
```

The 64 raw falls are a full-scale reset: every call drives the volume to the bottom and then brings
it back to the requested level, never adjusting from where it happened to be. The routine's second
call site is `0x800022E4`, inside the settings-reload path that re-reads the NVRAM through
`0x80046658` at `0x800022D8` and then passes `[global+106]`.

### Measured on the machine

`probe50`/`probe51` (`-seconds_to_run 90`):

- `r2 = 0x80247AA4`, `[r2+4] = 0x80250004` (the global block), `[r2+2912] = 0x803EB254` (the level
  word), `[r2+2916] = 0x80239568` (the table).
- The table's 32 bytes climb `0, 2, 4, 6, 8, 11, ... 61, 63, 63` — about two pulses a level, which
  is what makes 64 pulses a full-scale reset. `0x45` (`E`, of the string data that follows) is the
  byte after it, which is how the table's length is known.
- Level 0 at frame 300, **20 at frame 700**, and `[global+106] = 20`; `[global+19] = 0`; queue head
  and tail 0.

**What the measurement could not establish.** The write taps on this driver remain unusable as a
witness: probe50 tapped `0x7D010000-0x7D010007` and probe51 the whole 64 KB window, yet the
callback's reported address was neither the tap offset nor the instruction's address
(`0xFA020000/4` from PCs at `0xFF0007xx`), and offset 5 was reported as having zero writes while
the routine's own effect — level 0 → 20, queue reset — is plainly visible in RAM. So the pulse
count here comes from the instruction stream plus the measured table and end state, not from a
write counter: 64 + `table[20] - table[0]` = 64 + 42 = **106 pulses**, 318 writes, 4770 us. This is
the same class of hazard as §14.4 (`ppcdrc_add_fastram` blinding the work-RAM taps, and Lua
accesses never firing a tap): counters are not evidence here, content reads are.

### Port

`port/src/volume.js` — `SOUND_CONTROL`, `PULSE_DELAY_US`, `STEP_DOWN`, `STEP_UP`,
`FULL_SCALE_PULSES`, `LEVEL_TABLE`, `MAX_LEVEL`, `BOOT_SOUND_LEVEL`, `createVolume`,
`pulsesBetween`, `soundPulse`, `emitPulses`, `rampTo`, `initialiseVolume`. `udelay` and the
watchdog byte moved to `port/src/timing.js` because `boot.js` and `volume.js` both need them.
`sysreg.js` now records offset-5 writes in `bus.soundControl` (`{ value, writes }`), which is what
lets the boot baseline assert 318 rather than assume it.

Step 4 reports `detail: { volume: { previous: 0, reset: 64, ramp: { from: 0, target: 20,
direction: 'up', pulses: 42 }, pulses: 106, writes: 318, us: 4770 }, level: 20, globalByte19: 0,
queue: { head: 0, tail: 0 }, unported: [] }`.

Open, in the port's terms: the routine's argument. The ROM gets it in r3 — from `0x80046658`'s
return at the first call site, from `[global+106]` at the second — and the port does not model that
return yet, so `BOOT_SOUND_LEVEL` is the end state both call sites leave behind (20), not a
reconstruction of r3. `[global+0x13]`, which the routine clears, still has no identified reader.
## 18. The 2D init: 0x8000225C -> 0x80050A28

The call that clears the 2D RAM and builds the first display list. Worth stating plainly, because
its position in the sequence suggests otherwise: **it does not program the 2D registers.** The
k037122 register file at 0x74000000-0x740000FF is already loaded long before it runs — `probe52`
reads 0x0283, 0x002D and 0x01AB there at frame 300, and the call happens near frame 600 — and the
routine contains no store into 0x7400xxxx below 0x74010000.

### The routine

| address | what |
| --- | --- |
| 0x80050A38 -> 0x80050B6C | twelve geometry halfwords into `[global+0x330..0x348]` |
| 0x80050A40 | `memset32(0x74038000, 0x2000)` |
| 0x80050A54 | `memset32(0x74020000, 0x6000)` — together, all 128 KB of tile RAM |
| 0x80050A6C | `sth 0,[0x74010032]` — bank select 0 |
| 0x80050A78-0x80050AB0 | four passes of `memset32(0x74040000, 0x10000)` = 256 KB of char RAM each, bank advanced, watchdog kicked on the odd passes |
| 0x80050AB4 | `0x80050CE8` — font bitplanes into char RAM |
| 0x80050AB8 | `0x80050C1C` — nibble-expanded glyphs into char RAM |
| 0x80050ABC | `0x80050BD4` — five constants into tile RAM |
| 0x80050AC8-0x80050AE0 | `[0x74010030] = global+0x340`, `global+0x344 = 3`, `[0x74010034] = 3`, `[0x74010062] = 1` |
| 0x80050AE4 | `0x8000A980` — an assert: a `0x4C4B40 << 5` tick delay, then an infinite self-branch, if its check reports nonzero (§70.3) |
| 0x80050AE8-0x80050B08 | `0x80008F78`, `0x8000A5CC`, `0x800090A8` loop, `0x80009050` — the display list |
| 0x80050B0C-0x80050B30 | `OR 0x10` into `[[r2+8]+0x26]`, stored back, and its low half written to `0x780C0000` |
| 0x80050B34 | `0x800065E4` — `([global+0x0B] & 0xFE)` to `0x7D010007` |
| 0x80050B38, 0x80050B40 | `[global+0x304] = 0`, `[global+0x34A] = 1` |

`memset32` is `0x80034040` and counts **words**, not bytes (`stwu r4,[r3+4]` / `bdnz`), so `0x6000`
words is 0x18000 bytes and `0x2000` words is 0x8000: between them the whole 0x20000 bytes of tile
RAM, split at 0x74038000 so the tail is cleared first.

### Measured (`probe52`: frame 300 before the call, 700 and 1500 after)

`[global+0x330..0x34A]`:

```
FD70 FE50 0000 1000 1000 0000 0000 0000 EA02 0000 0003 00C8 0000 0100
```

matching the constants in `GEOMETRY`, with two notes: `+0x344 = 3` and `+0x34A = 1` are written by
this routine rather than by `0x80050B6C`, and `+0x332` measures **0xFE50** where the routine stores
**0x0E50** — something after this call sets bit 15 (not established what). `+0x34A` is 1 at frame
700 and 0 at 1500, so it is a consumed flag.

Tile RAM holds exactly the five control words and nothing else: a census every 0x100 bytes finds
0 non-zero samples out of 512, and the five words read back as `0xFFFE` at 0x74038004, `0x3E` at
0x74038404, `0x7C0` at 0x74038804, `0x7FE` at 0x74038C04 and `0` at 0x74038008 - so those words'
7 bytes are the only non-zero bytes in 128 KB. The same five words were in `k001604-map.md` §6 from
the static side; this is the machine agreeing with it.

The four control-window writes read back as **zero**, and that is not a failure of the test:
`hornet_map` has no handler for 0x74010000-0x7401FFFF at all. `m_cg_view` maps registers, tile RAM
and char RAM, so the window falls in the view's hole and the writes go nowhere in MAME. The port
stores them in its palette object, which is a decision, and it corrects an earlier note in
`k001604-mem.js`: the game *does* write this window — exactly these four words, once, at boot.

CG shared RAM went from all zeros at frame 300 to a display list at frame 700 (`0x78000000 =
0x00020003`, `0x78000004 = 0x010000C0`, `0x78000008 = 0x010000C0`, `0x7800000C = 0xFE45FE45`, and more
up to 0x2F), so the `0x8000A5CC` / `0x80009050` pair really does seed the list. The comm register
reads `0x00800000` (DSP state `0x80` in bits 16-23), which is the CG board's own status, not
something this call wrote.

### Port

`port/src/k001604-init.js` — `CG_CONTROL`, `GEOMETRY`, `TILE_CONTROL`, `clearWords`, `initialise2d`.
`port/src/global-block.js` — the `[r2+4]` structure this and the other steps read back; `volume.js`'s
`0x8008A78C` now clears its byte through the same block. Step 5 reports:

```
{ tileBytes: 131072, charBytes: 1048576, banks: [0,1,2,3], kicks: 2, tileControl: 6,
  charBanks: 4, charBytesPerBank: 262144, charBankAfter: 3,
  controlWindow: [0x74010030, 0x74010032, 0x74010034, 0x74010062], cgControl: 0,
  flags: { global304: 0, global34a: 1 }, unported: [ four entries ] }
```

`charBytes` is 1 MB because the ROM clears char RAM four times, once per board. Those four passes
now hit four different banks rather than rewriting one array: the halfword at 0x74010032 selects a
bank, and the port decodes its **low byte** into `K001604Ram.charBank`. The low byte is the only
lane that ever carries a number — a `sth` of 0..3 puts 0x00 at +0x32 and the value at +0x33 — which
is also why `0x80050CE8` and `0x80050C1C` write 0 there.

Four is the game's number, not a proven hardware width: MAME decodes no part of the window, and its
own CG view holds two boards (`m_cg_view` selects on the CG board id). What is established is that
the game selects 0, 1, 2 and 3 in turn and clears 256 KB at each.

So `charBytes` (bytes written) and `charBytesPerBank` (262144, distinct storage per pass) now agree
in the way that matters: `charBanks: 4`, `charBankAfter: 3`. Checked by pre-filling all four banks
with 0xFF and running the step on a fresh bus: every bank comes out zero, which would not happen if
the select were ignored. The whole boot, 1.2 M byte-writes included, takes ~25 ms in Node.

`cgControl` reports **0**, not the machine's `0xC0`: the port's `global+0x0B` is still 0 because the
code that sets it to 0xC0 runs earlier and is unported. The mask is right (`rlwinm 0,0x18,0x1e`
keeps bits 24-30, i.e. clears the low bit); the input byte is what differs.

Step 5 also reports `gaps: [0x80002254, 0x80002258]`, the two unported calls the ROM makes between
step 4 and this one. `bootSequence` computes that per step, so the port never claims the sequence is
contiguous when it is not.

### Unported, and why it stays that way for now

- `0x80050CE8` — 1bpp font planes: 0x80 iterations reading 8 source bytes each from `[r2+0x59C]` =
  0x8017DD70 (0x400 bytes), writing two complementary planes at 0x74040001+2k and 0x74044001+2k on a
  0x80-byte stride.
- `0x80050C1C` — nibble expansion: each source word's eight nibbles index a 16-entry halfword table
  at `[r2+0x598]` = 0x8017DD20 (measured: `0002 0003 0004 0005 0006 0000 … 0333 0444 0333 0444 0333
  0444`) and write bytes from 0x74043F01 and 0x74043F81 upward.
- `0x8000A5CC` / `0x80008F78` / `0x800090A8` -> `0x800065B0` / `0x80009050` — the display list, which
  needs the descriptor at `[r2+8]` and writes into CG shared RAM.
- the comm-register halfword at `0x80050AAC`, which comes from that same descriptor's `+0x26`.

None of them changes what step 5 writes today, and the char RAM they fill is never displayed (see
below), so the port reports them rather than embedding 1 KB of glyph data with no consumer.

### What stands between the port and a rendered frame

This call does not produce the first frame, and the reason is already in the port's own map notes:
the 2D layers are never enabled. Offsets 0x60 and 0x6C of the k037122 register file are never written
anywhere in the image, `draw_front_layer()` returns unless bit 31 of 0x60 is set, and the palette
window that would colour those layers receives four words at boot and nothing else. A faithful 2D
init therefore produces a cleared tile RAM, a font nobody draws with, and a display list the CG
board would consume — which is what the machine shows: the correct picture is Voodoo-only.

What a rendered frame actually needs, in order:

1. **The Voodoo side.** Neither Voodoo chip is modelled: no 0x7A000000 window, no command FIFO, no
   framebuffer, no swap. `probe52` shows the 2D init finishing and the machine settling into
   `0x800022B0` — and that queue feeds *sound*, not video — so frame traffic has to come from the CG
   board's output and the Voodoo command stream, neither of which the port reads yet.
2. **The CG board's display list.** The list seeded at 0x78000000 is consumed by the SHARC DSP;
   `cgboard.js` models the shared RAM and the boot protocol, not the DSP's rendering.
3. **A renderer.** Something has to turn the Voodoo state into pixels. The port has no rasteriser and
   no frame buffer, and every probe has run `-video none`, so no frame has ever been produced on
   either side to compare.

Items 1 and 3 are the real distance. The 2D init ported here is honest bookkeeping on the way, not a
step toward the picture.

## 19. The frame path: who touches the Voodoo, and what a frame needs (probes 53-61)

Everything up to §18 is boot: the PowerPC fills RAM and programs the 2D block. Nothing measured so
far produces a picture, for a structural reason this section pins down - **the PowerPC never touches
the Voodoo at all**. The frame path leaves the host through the CG shared RAM and is executed by the
SHARC, which is the PCI bus master the Voodoo hangs off.

### 19.1 Static: the image contains no Voodoo address

Scanning all 1,048,576 instructions of `dumps/ram.bin` for `addis rX,r0,imm` with `imm` in
`0x7a00-0x7aff` gives **zero hits**. The same scan for `0x7800` gives **31**, all in the code around
`0x80002650-0x800041E8` - the display-list builders. `hornet_map` agrees: it maps
`0x78000000-0x7800FFFF` and `0x780C0000-0x780C0003` to `konppc_device` and has no Voodoo window
anywhere in the PowerPC's 4 GB space. There is no PPC-side Voodoo routine to port.

`hornet_state::hornet` (hornet.cpp 1421-1429) is where the picture actually comes from:

| line | configuration | consequence |
|---|---|---|
| `VOODOO_1_PCI(config, m_voodoo[0], 0)` | Voodoo 1, one chip | 2 MB framebuffer, 4 MB TMU, 50 MHz |
| `set_fbmem(2)` / `set_tmumem(4,0)` | 2 MB FB, 4 MB texture, one TMU | the sizes the port must reproduce |
| `set_status_cycles(1000)` | status reads eat 1000 cycles | the firmware polls status; pacing matters |
| `set_cpu(m_dsp[0])` | **the SHARC is the bus master** | the PPC cannot reach the Voodoo |
| `vblank_callback().set_inputline(m_maincpu, INPUT_LINE_IRQ0)` | vblank -> PPC EXT0 | the only Voodoo-to-host line |
| `set_screen("screen")` | `set_raw(16 MHz, 644, 41, 553, 428, 27, 411)` | 512x384 visible, 17.227 ms per frame until the Voodoo programs its own video registers at frame 514, then 17.120 ms - measured, see §42 |

The PPC's whole job is the interrupt side of that loop: EXT0 fires once per vblank, `0x80000500`
dispatches it, `0x8000202C` builds the next display list into shared RAM, and the DSP - which has been
running since §12 - consumes it and feeds the Voodoo.

### 19.2 How the command stream reaches the chips: two SHARC windows

`hornet_state::sharc_map` (hornet.cpp 1057-1066) is the whole interface:

| DSP address | handler | what it is |
|---|---|---|
| `0x0400000-0x041FFFF` | `konppc::cgboard_shared_sharc_r/w` | the 128 KB CG shared RAM the PPC sees at `0x78000000` |
| `0x0500000-0x05FFFFF` | plain RAM | the DSP's private work RAM |
| `0x2400000-0x27FFFFF` | `k033906::memory_r/w` | **the Voodoo's 16 MB PCI BAR** |
| `0x3400000-0x34000FF` | `konppc::cgboard_comm_sharc_r/w` | the comm register the PPC writes at `0x780C0000` |
| `0x3500000-0x35000FF` | `konppc::cgboard_k033906_r/w` | the PCI bridge's own register window |
| `0x3600000-0x37FFFFF` | banked ROM | the 2 MB CG board ROM the firmware boots from |

So the stream is: PPC writes a display list into shared RAM -> DSP program reads it and writes Voodoo
commands into `0x24xxxxx` -> the bridge forwards them to the chip. Nothing about this path passes
through the host CPU again.

### 19.3 The bridge's protocol (k033906.cpp)

The bridge is not a passive window; it has a mode register and a small PCI configuration model.

- Its 0x100-byte window is either **PCI config space** (dword index = offset) or a **128 KB RAM**,
  selected by `m_reg_set`, which konppc sets from `BIT(comm, 29)` (`konppc.cpp:162`).
- Config registers it implements: `0x00` vendor/device ID `0x0001121a` (3dfx, Voodoo 1); `0x02`
  revision `0x04000000`; `0x04` **memBaseAddr, masked `0xff000000`** and hardwired to `0xff000000` when
  the firmware writes all-ones; `0x0f` interrupt line/pin/min_gnt/max_lat; `0x10` **initEnable ->
  `m_voodoo->set_init_enable()`**; `0x11`/`0x12` bus snoop; `0x14` a read-back scratch register.
  Anything else is a `fatalerror`, so the firmware only ever touches those.
- Memory accesses are forwarded to the Voodoo device unchanged; `konppc_device::voodoo_fifo_w` shows
  one translation the bridge family uses, `offset ^ 0x80000`, and `voodoo_w` shows that the same
  window can be rerouted to a network FIFO or NWK RAM when `m_nwk_device_sel` says so (other games on
  this driver, not this one).

### 19.4 What the chip decodes (voodoo.cpp, `voodoo_1_device::core_map`)

| BAR offset | range | meaning |
|---|---|---|
| `0x000000-0x3FFFFF` | 4 MB | registers: FBI + TMU, 4-byte each, FIFO writes from `0x400` (64-entry PCI FIFO), `0x000` is `status` |
| `0x400000-0x7FFFFF` | 4 MB | linear framebuffer |
| `0x800000-0xFFFFFF` | 8 MB | texture memory (4 MB populated here) |

`status` returns bit 6 = vblank, bits 7-9 = engine busy, bits 10-11 = displayed buffer, bits 12-27 =
memory-FIFO free space, bits 28-30 = pending swaps, and eats `status_cycles` clocks per read. A
`swapbuffer` write either swaps immediately or arms a vblank sync, which is what closes the loop: the
swap raises the vblank callback, which is `0x8000202C`.

### 19.5 Probes

**probe53 / probe55 - the host half runs every frame.** `0x8000202C` increments `[r31+0x30]`
(`r31 = [r2+4] = 0x80250004`) on entry. That word reads `0x00000009` at f600 and `0x00000B49` at
f3480: 2880 frames, 2880 increments, exactly one per frame. The descriptor at `[[r2+8]+0]` keeps the
list pointer in `+0x18`, and it moves every frame - 9 times by f600, 602 times by f4800, 167 distinct
values, all inside `0x78000000-0x780036xx` - while `0x78000020` takes 16 distinct words over the same
run (`00020003 010000C0 010000C0 FE45FE45`, `F5D9F5D9`, `FE67FE67`, `FCD4FCD4`, `FD05FD05`...). So the
PPC really is producing a fresh list each frame, and the gate at `[r31+2]` (`global+2`) stays 0, which
is the condition for taking the list-building path.

PC samples (one per frame): idle loop `0x8008A71C` 2145, boot poll `0x800022B0` 407, page
`0x8000A000` 265, `0xFF000000` (an unmodelled SRAM aperture) 201, `0x80004000` 63, `0x80006000` 40.
The ISR body itself never lands on a sample - it is far shorter than a frame - which is why the
counter matters more than the histogram.

**probe54 - the far side.** `:voodoo0` exposes **no** state entries and no address space, so the
counters inside voodoo.cpp (`m_swaps`, `m_triangles`, `m_reg_writes`) cannot be read from Lua. `:dsp1`
exposes 97: PC, PCSTK, IMASK, IRPTL, MODE1/2, the 16 address registers I0-I15 and the modify
registers. Samples: `IMASK=0x0183`, `IRPTL=0x30000`, `MODE2=0x80013`; PC falls in page `0x20000`
2608 of 3600 samples (the DSP's idle/poll loop at `0x2003C`), with 340 in `0x22000`, 41 in `0x23000`
and 10 in `0x21000` - real work, not a parked core. `I0 = 0x02480058` in 1798 of 2999 samples and
`I1 = 0x0400022` (shared RAM offset 0x22) in the same count.

**probe58 - the taps are blind on this machine too.** probe57 had counted zero writes into
`0x2400000-0x27FFFFF`, which would have contradicted the register evidence. As a control, the same
taps went on ranges the DSP provably uses - `0x500000-0x5FFFFF` data RAM and `0x400000-0x41FFFF`
shared RAM - and counted **zero reads and zero writes over 2400 frames** on all five ranges. The
SHARC is interpreted, not DRC'd, but its space is still tappable in name only here. So no write count
for the Voodoo exists on this build, and probe57's zero was an instrument failure, not a fact.

**probe61 - the pointer registers move.** Over 1799 samples: `I0` takes 194 distinct values from 0 to
`0x3400000` (the comm window), 930 of them inside the PCI aperture; `I1` takes 187 distinct values and
hits exactly `0x2480000` - 0x80000 into the aperture - 30 times, alongside `0x0400022` 1254 times; `I4`
takes 611 distinct values, 945 samples in shared RAM, which is the firmware walking the list the PPC
just wrote. `I2` reaches `0x37DD814` (the CG ROM bank) and `I3` `0x143F000`.

That is what the firmware does, as far as this machine can be observed: it reads the display list out
of shared RAM through `I4`, and it forms addresses inside the Voodoo's aperture and the comm window
through `I0`/`I1`. It is not proof of the command volume, and the exact DSP-address-to-BAR-offset
translation the bridge applies is still unknown.

### 19.6 What the port must build before it draws anything

In dependency order. Nothing here exists yet.

1. **The EXT0 frame path.** `0x80000500` dispatcher (only the EXT0 arm matters) -> `0x8000202C` ->
   `0x80006720` (palette entry + sysreg write), the list helpers `0x800090A8`, `0x80009050`,
   `0x80008F78`, the commit `0x800090FC`, the two conditionals `0x8000F908` / `0x8000EFCC` and the
   tail call `0x80004E068`. The state they read is already partly modelled in `global-block.js`;
   what is missing is the descriptor at `[r2+8]` -> `0x8025030C`, its `+0x18` cursor, the
   `[global+0x30]` frame counter and the `[global+2]` gate.
2. **The display-list format.** The words the host writes at `0x78000000`: 16-bit opcodes
   (`0x0002`, `0x0003`, `0x0001`...) with halfword payloads, ~0x2E00 bytes of it per frame, with a
   per-frame colour/flush word of the shape `0xFExx`. Nothing decodes this yet; it is the contract
   between host and CG board and the port needs it exactly to reproduce a frame.
3. **The CG board side of shared RAM.** `cgboard.js` models 128 KB, the comm register and the boot
   protocol (§12). It needs the bank select (`comm` bit 24, `m_cg_view`), the list cursor handshake
   and the 0x80000-offset translation the bridge performs.
4. **DSP execution, or its equivalent.** Either an ADSP-21062 interpreter running the firmware (re-dumped word-wise in `probe199`'s format, because `dumps/p29_prog.bin` does not
   disassemble - §12) with the SHARC map above (program 0x20000, shared/dataram/comm/PCI/ROM
   windows, DMA channel 6 boot, IRQ0/IRQ1, `write_stall`), or a reimplementation of what the firmware
   does with the list - which is not yet characterised beyond "reads via `I4`, addresses the
   aperture via `I0`/`I1`". This is the largest unknown in the whole port: without it nothing
   generates Voodoo commands.
5. **A Voodoo 1 model.** BAR decode per 19.4; the register table (status, clip, triangle setup,
   stipple, texture mode/LOD/base, blend, depth/fog, `swapbuffer`); the 64-entry PCI FIFO plus the
   memory FIFO; triangle/line rasterisation at 1 px/clock with the Voodoo's 12.12 fixed-point
   pipeline; texture fetch with the 4 MB TMU; front/back buffer swap on vblank; and the output stage
   (`update()` producing 512x384 from the displayed buffer with the `fbiInit` offsets).
6. **Frame timing.** A 58.4112 Hz vblank source that runs: vblank -> EXT0 ISR (host) -> DSP program ->
   Voodoo raster and swap, with the status-register cycle eating kept, since the firmware polls it.
7. **Interrupt plumbing.** Vblank -> EXT0 vector -> `0x80000500`. The port currently has no interrupt
   delivery at all; `runFrame` would have to become "vblank, ISR, DSP slice, rasteriser, swap".

### 19.7 Measurements still missing

- ~~A reference frame.~~ Resolved: see §20. A run with the video output enabled plus `-mngwrite`
  writes a frame stream (MAME puts it in `snapshot_directory`, i.e. `snap/`), and
  `tools/mame0289/extract_mng.py` turns it into PNGs. The first captured frames show the boot text
  screen, which is the **2D tile layer** - so the first frame does not need any of §19.
- **The bridge's offset translation**, so the port knows which BAR region `0x2480000` addresses.
- **The display-list opcodes**, i.e. what the host asks the board to draw.
- **The firmware's job**, beyond the register evidence in 19.5.

## 20. The first picture is 2D, not the Voodoo: the boot text screen (probes 64-65)

The game does reach a visible screen, and it does so **before** any Voodoo traffic exists. That
overturns the conclusion in 18.4 and 19.6 that a frame needs the Voodoo path; the 3D picture still
does, but the first frame does not.

### 20.1 What is on screen, and when

A 14-second run with the video output enabled and `-mngwrite` produced 813 frames at 512x384
(`snap/p63.mng`; `tools/mame0289/extract_mng.py` rebuilds them as PNGs from the bare MNG chunk
groups MAME writes). Note that MAME prefixes relative recording paths with `snapshot_directory`, so
the file lands in `snap/`, not the working directory.

| frame | content |
|---|---|
| 0-380 | black |
| ~400 | `GK713 NWK-LC SYSTEM Ver.K*B` / `(C) 1998 KONAMI ALL RIGHTS RESERVED.` / `<RTC Check>`, white on black, 8x8 glyphs starting at the top-left |
| 469 | the same, plus `RTC OK` in green |
| ~520 on | black again |

`hornet_state::screen_update<Which>` (hornet.cpp 625-630) is the reason this is decidable:

```cpp
m_voodoo[Which]->screen_update(screen, bitmap, cliprect);
m_k037122[Which]->tile_draw(screen, bitmap, cliprect);
```

The screen is the Voodoo framebuffer with the K037122 tile layer composited **on top**. The
PowerPC cannot reach the Voodoo (0 `lis 0x7A00` sites in the image, 19.1), so any text it prints must
be the tile layer - and the tile layer is exactly what the boot has been filling: `0x7402xxxx` and
`0x7404xxxx` writes, the tile and char RAM that boot step 5 clears and the font routines fill.

### 20.2 The 2D state while the text is up (probe65, f420)

The register file at `0x74000000`:

| reg | value | meaning |
|---|---|---|
| `0x00` | `02830027` | horizontal total / hsync width |
| `0x04` | `002D002F` | h front porch / back porch |
| `0x08` | `01AB0005` | vertical total / vsync width |
| `0x0C` | `000C0019` | v front porch / back porch |
| `0x14` | `03FA0000` | reads back `0x3FA` (`reg_r` hardcodes `0x000003fa`) |
| `0x20` | `FD700E50` | scroll X `0xFD70` (-656), scroll Y `0x0E50` (+3664) |
| `0x24` | `00000000` | per-line increment: incxx `0x0000`, incxy `0` |
| `0x28` | `10000000` | per-pixel increment: incyx `0x1000`, incyy `0` |
| `0x30` | `EA2A0000` | bit 16 clear -> 256x64 tilemap; bits 0-2 = 0 -> char RAM bank 0 |
| `0x34` | `000000C8` | bit 2 clear -> **CLUT at tile-RAM 0x00000, tilemap at tile-RAM 0x08000**; bit 16 clear -> scrolly -= 0x1000 |
| `0x38`,`0x3C` | 0 | |

probe64 tracked the memory behind it:

| frame | tile RAM (first 16 KB words) | char RAM (first 16 KB words) | 0x74038004 / 0x74038404 / 0x74038C04 |
|---|---|---|---|
| 200 | 0 non-zero | 0 | 0 / 0 / 0 |
| 300-470 | 773 | 3247 | 0 / 0 / 0 |
| 500 | 0 | 2003 | `0000FFFE` / `0000003E` / `000007FE` |
| 700-1000 | 792 -> 0 | 2003 | unchanged |

So the text is drawn from data the game wrote between f200 and f300, and it disappears when the 2D
init (`0x80050A28`, probe64 shows its control words appearing between f470 and f500) clears tile RAM
out from under it. The screen stays black afterwards because the next stage is the CG board's job.

The dump at `0x74020000` is **not** a tilemap - it is the CLUT, as `reg[0x34]` says:
`00000000 0000E738 0000C630 0000A528 00008420 00006318 00004210 00002108`, a brightness ramp
(white fading down), which is where the white and green text colours come from. The tilemap lives at
`0x74028000`. Char RAM (bank 0) holds zeros up to `0x740400C0`, then `00FF` markers - plane data for
the glyph set.

### 20.3 K037122, as MAME implements it (quoted for the port)

`src/mame/konami/k037122.cpp` is the whole spec of the layer the port needs:

- **Windows**: register file `0x74000000-0x740000FF` (256 dwords, `reg_r/w`); tile RAM
  `0x74020000-0x7403FFFF` (128 KB: CLUT and tilemap share it); char RAM `0x74040000-0x7407FFFF`
  (256 KB mapped, but the device holds 2 MB and windows 128 KB at a time).
- **Tile entry** (one dword in tile RAM): bits 0-13 tile code, bits 17-21 CLUT bank, bit 22 flip X,
  bit 23 flip Y.
- **Char tile**: 8x8, 8 bpp, 128 bytes, 8 planes, with the x order `{16,0,48,32,80,64,112,96}` - i.e.
  columns 0 and 1 swap, 2 and 3 swap, and so on. Transparent pen is 0.
- **CLUT entry** (dword in tile RAM): `R = pal5bit(data >> 6)`, `G = pal6bit(data >> 0)`,
  `B = pal5bit(data >> 11)`; 8192 entries (256 colours x 32 banks), 4 bytes each.
- **Char bank**: `m_reg[0x30] & 7`, applied on every `char_r/w` as a 128 KB (0x10000 dword) offset.
- **Draw**: `draw_roz` with `scrollx = reg[0x20] >> 16`, `scrolly = reg[0x20] & 0xffff`,
  `incxx = reg[0x28] >> 16`, `incxy = reg[0x28] & 0xffff`, `incyx = reg[0x24] >> 16`,
  `incyy = reg[0x24] & 0xffff`, with `scrolly -= 0x1000` (or `0x2000` for the 128x128 map) when
  `reg[0x34]` bit 16 is clear. `reg[0x30]` bit 16 set selects the 128x128 map, else 256x64.

The state measured in 20.2 is a 1:1, unscaled layer: increment 0x1000 in 4.12 is exactly 1.0, so the
layer is just a scrolled tilemap, and the port needs no ROZ interpolation for this frame.

### 20.4 What the port needs for its first frame

1. **A K037122 model** per 20.3: register file with the `0x34` side effects (CLUT base, tilemap base),
   tile RAM as CLUT + tilemap, char RAM banks, `tile_draw` with the scroll/increment maths, and the
   CLUT decode. Small and self-contained - this is where a picture actually comes from first.
2. **The code that writes the tilemap and glyphs.** The `lis 0x7402` sites are only four
   (`0x800025E4`, `0x800026CC`, `0x80050A0C`, `0x80050A4C`) while `lis 0x7404` has 61, mostly in
   `0x80002400-0x800027FF` - the boot's text console. That block is the next thing to port: it is
   what turns a string like `0x800AAE98` ("GK713 NWK-LC SYSTEM Ver.K*B") into tile entries and
   glyph writes.
3. **The font expansion** from 18: `0x80050CE8` (font bitplanes from `0x8017DD70`) and `0x80050C1C`
   (nibble table `0x8017DD20`) fill char RAM with the glyph set the text console then points at.
4. **A frame reference**: `snap/p63_f0402.png` (text up) and `snap/p63_f0469.png` ("RTC OK"), plus
   `snap/p63_first.png` (black) for the baseline. Compare pixel for pixel.

The Voodoo work in 19 is still the path to the attract-mode picture, but it is no longer the path to
the first frame, and nothing about the first frame needs the DSP.

### 20.5 Open question this raises

The port models a palette at `0x74010000`, but K037122 keeps its CLUT inside tile RAM at
`0x74020000`, and `0x74010000-0x7401FFFF` is a hole in MAME's view. So the four halfwords the 2D init
writes at `0x74010000` are not palette data for this chip. Either they belong to a second 2D block
(the port's `k001604-init.js` reading), or the board has a device MAME does not model. Worth settling
before the port draws colours.

## 21. The 2D layer: what is built, and the one number still missing

### 21.1 The char bank was at the wrong address

§18 recorded the bank select at `0x74010032`. It is **`0x74000032`** - the low half of K037122
register 0x30 - and both writers compute it the same way:

```
80050a58  lis   r6,0x7400 / addic r28,r6,-0x4070   ; r28 = 0x73FFBF90
80050a6c  sth   r27,[r28+0x40A2]                  ; +0x40A2 = 0x74000032
80002424  addic r27,r4,-0x4070  (with lis r4,0x7400)
8000243c  sth   r31,[r27+0x40A2]                  ; the RAM-test filler
```

MAME agrees: `k037122_device::char_r/char_w` do `m_char_ram[offset + bank * (0x40000/4)]` with
`bank = m_reg[0x30] & 7` over a 2 MB array - **eight banks of 256 KB**. The port now models that
(`CHAR_BANK_REG`, `selectCharBank`, `CHAR_BANKS = 8`), and the 2D init's four clears of 256 KB are
four of the eight banks.

### 21.2 `0x80002400-0x80002700` is not a console

That block is the RAM-test pattern filler. Its inner routine, `0x8000232c`, is a 20-instruction
PRNG:

```
80002330  lis   r5,0x5d59 / addic r5,r5,-0x749B   ; 0x5D598B65
8000233c  mullw r3,r3,r5
80002340  addis r3,r3,0x19 / addic r3,r3,0x660d   ; +0x19660D
80002348  mullw r5,r3,r5
```

with a down-counter at `[r4]` reloaded with 0xFE. The four wrappers around it (`0x8000494c`,
`0x80004ad0`, `0x80004b80`, `0x80004c1c`) store its output as halfwords, bytes and words, and the
0x2400 block points them at char RAM (`0x7407FFFE` downwards, banks 3 down to 0) and at tile
entries. So it fills memory with pseudo-random patterns for the memory test - there is no text
console at that address to port.

### 21.3 The boot text *is* the tile layer (probe 67)

Sampling tile RAM every 10 frames against the recorded frame sizes from `snap/p63.mng`:

| frame | tile entries | first tiles of row 1 | MNG frame |
|---|---|---|---|
| 300-360 | 3072 (all 0x00000040) | 0x40 x8 | blank (595 bytes) |
| 370-420 | 152 | 0x40 0x87 0x8B 0x67 0x61 0x63 0x40 0x8E | **text, 3536 bytes from f368** |
| 430-480 | 166 | same + one more row | **3536 -> 3748 bytes at f426** |
| 490+ | 0 (2D init cleared) | 0 | **blank from f484** |

Content and screen change at the same frames, three times over, so the text is `k037122::tile_draw`
and nothing else. The uniform 0x40 at f300-360 is the RAM-test fill, and it is invisible because
glyph 0x40 is empty in char RAM - which is also why the port's first render of MAME's f420 state
came out black.

### 21.4 It matches: `node tools/compare-frame.mjs` reports 0 differing pixels

Three corrections, all measured rather than reasoned:

**The glyph layout.** A glyph is 128 bytes: 8 rows of 16 bytes, each row holding eight 16-bit
words whose **high byte is the pen** and whose low byte is unused. Glyph 0x87's row 1 is
`00 00 00 06 00 03 00 01 00 03 00 06 00 00 00 00`, i.e. pens 0,6,3,1,3,6,0,0. Reading it as packed
bitplanes (what `char_layout`'s offsets suggested) decodes every glyph as blank - which is the
first reason the layer drew nothing. Reading the words little-endian puts the pen in the high byte
of the value instead (pens 0x0600, 0x0300...), which land on empty CLUT banks and also draw nothing.
Glyph 0x40, the tile the RAM test fills the whole map with, is all zero, so a map full of 0x40 is
correctly blank.

**The missing 41, 27 pixels.** `draw_roz_core` starts with

```
startx += blit.cliprect.left() * incxx + blit.cliprect.top() * incyx;
starty += blit.cliprect.left() * incxy + blit.cliprect.top() * incyy;
```

and the cliprect for this layer is the screen's visible area, which `set_raw(16 MHz, 644, 41, 553,
428, 27, 411)` puts at (41, 27). At frame 420 the scroll register holds -656, -432 in 12.4 =
(-41, -27) px, so the inset cancels the scroll exactly and the text lands at the top-left of the
picture. `K037122Renderer` now adds `VISAREA.minX << 16` / `VISAREA.minY << 16` to the start; before
that it drew the same 3688 pixels 41 px right and 27 px down, and only 189 of them overlapped the
capture.

**The scroll question was a false alarm.** Registers written to the chip are *device handler*
writes, not DRC fastram, so a tap on `0x74000000-0x740000FF` does fire even though taps on the
PowerPC's RAM ranges did not (probe 58). Probe 68 tapped it for the whole boot: **24 register
writes in the entire run**, of which

```
f213 +20=FD700000&FFFF0000   f213 +20=00000E50&FFFF
f213 +24=00000000&FFFF0000   f213 +24=00001000&FFFF
f213 +28=10000000&FFFF0000   f213 +28=00000000&FFFF
f215 +20=FD700000&FFFF0000   f215 +20=00000E50&FFFF
```

and nothing afterwards. The value at `tile_draw` time is therefore identical to the value a
frame-end sample reads - there is no per-frame reprogramming and no hidden pre-draw value. The
(49, 35) prediction was right about the arithmetic and wrong about the origin: the cliprect offset
was missing, not the register.

### 21.5 What the check now covers

`tools/compare-frame.mjs` feeds `port/src/k037122.js` the state `probe66` dumped from MAME at frame
420 - the register file, the 128 KB tile RAM and the 256 KB char bank - renders it, and diffs
against the captured frame `snap/p63_f0402.png`:

```
registers: 0x20=fd700e50 0x24=00001000 0x28=10000000 0x30=ea2a0000 0x34=000000c8
char bank 0, CLUT at 0x0, tilemap at 0x8000, map 256x64, scroll (-41,-27) px
drew 3688 opaque pixels; reference lit pixels 3688
differing pixels: 0, max channel delta: 0
```

All 3688 lit pixels agree exactly, so the register decode, the CLUT/PAL5/PAL6 maths (pen 1 is
231,227,231 - the same value the capture has at (11,9)), the tilemap entry decode, the glyph layout,
the tile flip bits and the scroll/origin handling are all right for this frame. The text the capture
shows is this layer: "<RTC Check>" at y=33 and the "RTC OK" line that appears at frame 426 come from
tile rows 3 and 4 of the same map.

## 22. The console: the boot code that wrote the text screen

§21 proved the boot text is the 2D tile layer and that the port renders MAME's frame from MAME's tile
RAM. This section is the other half - the routines that *produced* that tile RAM, ported so the
port's own boot writes it.

### 22.1 Finding the writer (probes 69-71)

Taps on the CG window fire (probe 68 proved it for the register window; these writes are device
handlers, not DRC fastram). Probing `0x74020000-0x7403FFFF` by subrange gave the whole 2D path:

| what | writes | PCs |
| --- | --- | --- |
| CLUT banks | 1024 dwords at `0x74020000-0x74020FFC` | `0x80053984` (256), `0x80053994` (228), `0x800539A0` (256), `0x800539AC` (214) |
| window fill | 3072 dwords | `0x800542DC` (1756), and the same call sites |
| char RAM | 1712 bytes | `0x80053ABC`, `0x80053F18`, `0x80053F1C`, `0x80053F40`, `0x80053F58` |

and the tile RAM census across frames:

```
f352  tile+0000=773  tile+8000=2048  tile+10000=1024   (the fill: 3072 non-zero entries)
f372  tile+0000=773  tile+8000=152   tile+10000=0      (the text, and the fill is gone)
f430  tile+0000=773  tile+8000=166   tile+10000=0      ("RTC OK" adds 14)
f500  tile+0000=0    tile+8000=0     tile+10000=0      (the 2D init clears it: §18)
```

The 3072 writes are the console's own window fill, not a memset: `0x80054278` stores one constant
entry over a rectangle, and the window is 0x30 by 0x40 cells.

### 22.2 The routines

| address | what |
| --- | --- |
| `0x8005419C` | zeroes the console context at `[r2+0x60C]` = `0x80300C54`, sets 0x30 columns x 0x40 rows, calls `0x80053958` |
| `0x80053958` | the 2D-ready path: CLUT banks, char RAM font, tile-RAM control words |
| `0x80053A28` | one CLUT bank: entry 0 = 0, entries 1-254 from the ramp at `0x80180140`, entry 255 = the bank's mask |
| `0x80054278` | rectangle fill: `stwu` stride 4 inside a row, `0x400` between rows |
| `0x800545D8` | `putc` |
| `0x80054584` | `puts` |
| `0x80054380`, `0x80054524` | printf wrappers, using the formatter at `0x80053B18` |

`0x80053A28` in full - the four banks are one ramp masked to a channel each, which is how the chip
gets dedicated 256-entry green/red/blue palettes on top of the full-colour bank 0:

```
80053a2c  rlwinm r5,r3,10,0xFFFFFC00   ; bank << 10 = bank * 0x400 bytes
80053a30  addi   r8,r5,0x74020000
80053a38  li     r0,0        / stw r0,[r11]        ; entry 0 = 0
80053a48  mtctr  0xFE                                ; 254 entries
80053a54  lhzu   r6,2(r9)                            ; ramp halfword, r9 = [r2+0x61C]
80053a5c  rlwinm r0,r6,28,0x3E      ; rotate right 4, bits 1-5   -> green
80053a60  rlwinm r5,r6,11,0xF800    ; shift left 11, bits 11-15  -> blue
80053a64  rlwinm r6,r6,28,0x7C0     ; rotate right 4, bits 6-10  -> red
80053a70  and    r0,r0,r4           ; the bank's mask
80053a74  stwu   r0,4(r8)
80053a84  stw    r4,4(r12)          ; entry 255 = the mask
```

The masks are `0xFFFF`, `0x3F`, `0x7C0`, `0x7FF` for banks 0-3.

`putc` (0x800545D8) is where the tile codes come from:

```
8005461c  rlwinm r6,r3,1,0x1E0      ; (char << 1) & 0x1E0
80054620  and    r3,r3,0xF          ; char & 0xF
80054638  addc   r3,r3,r6           ; tile code
80054640  rlwinm r6,r6,10,0xFFFFFC00 ; cell row << 10
80054648  addi   r6,r6,0x74020000
8005464c  addic  r8,r6,0x7C00        ; -> 0x74028000 after the stwu pre-advance
80054658  addc   r3,r3,[r4+0x1C]     ; + the console's tile base
80054664  addc   r3,r3,[r4+0x24]     ; + its attribute word (flip/colour bits)
80054668  mtctr  2                   ; two stores, 0x400 apart
800546fc  rlwinm r5,r6,4,0xFFFFFFF0  ; +0x10 for the second tile
80054704  stwu   r5,0x400(r8)
```

So a character is a **16-pixel-tall cell**: tile `code` on the upper 8 rows and `code+0x10` on the
lower, at `0x74028000 + cellRow*0x400 + cellColumn*4`. The mapping is bijective -
`c = (code & 0xF) | ((code >> 1) & 0xF0)` - which is how the captured tilemap decodes back to text:

```
row 1  " GK713 NWK-LC SYSTEM Ver.K*B"
row 3  " .. 1998  KONAMI ALL RIGHTS RESERVED."   (the two dots are codes 0x1C, 0x1D)
row 7  "<RTC Check>"
```

`tools/ghidra/scripts/decode-console.mjs` does that decode, and those three lines are what the port's
console prints.

### 22.3 The font is not the 2D init's font

`0x80050CE8` and `0x80050C1C` are real and now ported:

- `0x80050CE8` reads 0x80 glyphs of 8 bytes at `0x8017DD70` and writes **two complementary planes**
  per pixel: bit set -> 1 at `0x74040001+2k` and 0 at `0x74044001+2k`, bit clear -> the other way
  round, 0x10 bytes per row and 0x80 per glyph. The second plane lands on glyph codes 0x80-0xFF, so
  the high half of the code space is the inverse of the low half.
- `0x80050C1C` splits dwords at table `+0x0C` and `+0x2C` into nibbles, indexes the 16-entry halfword
  table at `0x8017DD20` (`table[0] = 0x0002`, `table[1] = 0x0003`) and stores the halfword every
  second byte from `0x74043F01` and `0x74043F81` - the last two glyphs at halfword density.

But they are **not** what the boot text is drawn with. The machine's char RAM at frame 420 holds a
multi-level font (glyph 0x87 row 1 = `00 00 00 06 00 03 00 01 00 03 00 06 ...`, pens 1, 3 and 6),
while both expansions above write single-bit pens. The console's own glyphs come from the routine
at `0x80053E08` reached from `0x800539D4`, with `r3 = [r2+0x614]` and `r4 = [r2+0x618]`; the loop at
`0x80053E7C-0x80053F78` is an LZ-style decompressor - literals, two-byte records, and back-references
copied out of a 0x1000-byte window (`stbx r30,r21,r27` with `r27 & 0xFFF`) into char RAM.

### 22.4 What the port produces

`port/src/console.js` + `port/src/rom-tables.js` (the game data copied out of the image) hold the
console, and `bootSequence` itself runs it: `BOOT_SCREEN` (0x8005419C -> 0x80053958) is a boot
stage of its own at frames 352-426, between the 2D writers (frame 213) and the init calls (440 on),
reported as `screen` and `rtcScreen` and listed in `ported`, so the picture comes out of the boot
rather than out of whichever tool ran next. The moment it leaves is what `boot.snapshot` records
(§39). `node tools/verify-console.mjs` on a fresh bus:

```
boot: init-5-of-16, 5 steps, 10 unported
console: 4 CLUT banks (1024 words), font 16384 bytes decoded from 4145 stream bytes, 16384 pixels uploaded
console: filled 3072 entries, 152 text entries, 3224 tile writes
CLUT (0x0000-0x0FFF):     0 of 1024 dwords differ
tilemap (0x8000-0x17FFF): 0 of 16384 dwords differ
char RAM (bank 0):        0 of 262144 bytes differ
render from the port's own RAM: 3688 pixels drawn (capture has 3688)
frame: 0 pixels differ, max channel delta 0
MATCH
```

The port's own boot now produces the whole frame - palette, tilemap and glyphs - and the check
reaches 0 differing pixels without reading MAME's char RAM. §23 is the last piece that made char RAm
match: the console font decompressor.

## 23. The console font decompressor (0x80053E08)

The font the boot text is drawn with is neither of the two expansions in §22.3. It is a 16 384-byte
bitmap decompressed from a stream at `0x8017F108`, then written into char RAM a halfword at a time.

### 23.1 The stream

`[r2+0x614]` points at `0x8017F108`, and its first dword is the output length:

```
00004000 01 ff ee ff 00 0f 12 0f 24 0f 36 0f 3c 02 ed f5 10 4e 0e e7 ...
```

0x4000 is 16 384 bytes = 256 glyphs of 64 pixels, which is the whole 8x8 font. The 4141 bytes after
the length decode to exactly that many, and the routine never reads past them.

### 23.2 The algorithm: canonical Okumura LZSS

Every constant in the disassembly is Okumura's LZSS with N = 0x1000, F = 18, THRESHOLD = 2:

```
80053e4c  lwz    r22,0(r31)          ; output length
80053e50  addic  r20,r31,4           ; data follows it
80053e5c  li     r27,0xFEE           ; r = N - F = 4096 - 18
80053e84  ...    -0xFA00 ...          ; a timeout against 0x80001528's clock, and watchdog kicks
80053ea0  rlwinm r17,r17,31,...       ; flags >>= 1
80053eb8  bso    cr5,...              ; bit 8 still set -> flags have bits left
80053ec0  ori    r17,r3,0xFF00        ; else take a new flag byte
80053ed0  bnso   cr7,0x80053EF4       ; bit 0 set -> literal, clear -> back reference
80053efc  rlwimi r31,r28,4,0xF00      ; position = b0 | ((b1 & 0xF0) << 4)
80053f04  addic. r28,r3,2             ; length   = (b1 & 0x0F) + 2
80053f40  stbx   r30,r21,r27          ; copy from the window, advance and wrap at 0xFFF
```

`0xFEE = 4096 - 18` is the giveaway: that is where Okumura's `r` starts. The port implements it
directly, in `decompressFont`.

### 23.3 From the decompressed bitmap to char RAM

`0x80053AAC` writes one pixel per call:

```
80053aac  andi. r0,r3,0xFF
80053af8  sth   r0,0(r4)             ; the argument's low byte
80053afc  addic r4,r4,0x2             ; one halfword per pixel
80053b00  stw   r4,0x10(r3)           ; the console's char-RAM cursor
80053aec  sth   r5,0x40A2(r6)         ; and the bank select when the cursor passes 0x74080000
```

Two values are remapped, and the remapping is measured rather than read: over the 16 384 pixels the
stream produces, **0x00 reaches char RAM as 0xFF and 0xFF as 0x00, while 0x01-0x08 pass through
unchanged** - 16 384 of 16 384 agree with MAME's char RAM under that rule, and 2792 disagree without
it. So the stream stores the font as ink = 0x00 on a 0xFF page, with a few grey levels carried as
themselves. The pixel order is row-major and matches `glyphPixel`: pixel k of the font is the
halfword at `0x74040000 + 2k`, whose low byte is the pen.

### 23.4 Result

```
char RAM (bank 0): 0 of 262144 bytes differ
frame: 0 pixels differ, max channel delta 0
```

The boot text screen is now produced entirely by the port: five init steps, the CLUT, the
decompressed font, the console's three lines - and the render from that RAM is pixel-identical to
`snap/p63_f0402.png`. Nothing in the frame path reads MAME's memory any more; `compare-frame.mjs`
still renders from the dumps as a regression check on the renderer itself, and
`verify-console.mjs` renders from what `bootSequence` wrote - it imports nothing but the boot
and reads `boot.screen`, and throws if the boot reports no screen.
## 24. The second console screen: the green RTC line

### 24.1 What changes between the two screens

`probe 67` dates the screens: text alone spans frames 368-425 (152 tilemap entries), the state with
the RTC result spans 426-483 (166), and the 2D init clears it at 484. `probe72` dumps the same three
regions `probe 66` took, at frame 460 instead of 420, so the second state has a reference of its own.
Diffing the two:

```
char RAM diff:            0 bytes of 262144
register file diff:       0 bytes of 256
tile RAM dwords changed:  14
  +0x2400 0x00000040 0x000000a2 0x000000a4 0x00000083 0x00000040 0x0002008f 0x0002008b
  +0x2800 0x00000050 0x000000b2 0x000000b4 0x00000093 0x00000050 0x0002009f 0x0002009b
```

Fourteen dwords in 128 KB. So the second screen is not a new frame, a new font or a new palette: it
is seven more cells printed into the console that is already up.

### 24.2 Reading those fourteen dwords

`+0x2400 / 0x400` is cell row 9, column 0, and the second row is the same seven entries `+0x10` -
exactly `putc`'s pair of stores (one at the cell, one a screen row down). Decoding with
`characterFor` (the inverse of `(c & 0xF) | ((c << 1) & 0x1E0)`):

```
0x40 -> 0x20 ' '     0xa2 -> 0x52 'R'     0xa4 -> 0x54 'T'     0x83 -> 0x43 'C'
0x40 -> 0x20 ' '     0x8f -> 0x4f 'O'     0x8b -> 0x4b 'K'
```

That is `" RTC OK"`: a leading space, `RTC`, a space, `OK`.

### 24.3 Why "OK" is green

The last two entries are `0x0002008F` and `0x0002008B` rather than `0x0000008F` and `0x0000008B`:
bit 17 set, which is the low bit of the tilemap entry's CLUT bank field (bits 17-21). Bank 1 is the
one `0x80053A28` builds with mask `0x3F` - green only - and its entry 255 (the pen the font's ink
uses) is the mask itself, `0x00003F`: red 0, green 0x3F, blue 0. `pal6(0x3F)` is 255, so the pen is
pure green.

So the colour is a tile attribute, not a second font or a palette swap: `RTC` stays in bank 0 (full
colour, white) and the last two cells carry bank 1.

### 24.4 What the port does

`port/src/console.js` gained `CONSOLE_RTC_LINE` (row 9, column 0, `" RTC OK"`, green from cell 5,
attribute `0x00020000`) and `printRtcOk`, which uses the same `putc` against the console that is
already up - no clear, no refill, because the machine does not clear: all 152 entries from frame 420
are still there at frame 460. `bootSequence` runs it after the first screen and reports it as
`rtcScreen`; both stages report a `snapshot` of tile RAM as they left it, so a check can render the
first screen even though the boot has already drawn the second over it.

`node tools/verify-console.mjs`:

```
boot: init-5-of-16, 5 steps, 10 unported, screen from 0x8005419c -> 0x80053958
first screen: 4 CLUT banks (1024 words), font 16384 bytes decoded from 4145 stream bytes, 16384 pixels uploaded
first screen: filled 3072 entries, 152 text entries
second screen: row 9 col 0 " RTC OK" (7 cells, 14 tile writes)
  entry codes: 0x40 0xa2 0xa4 0x83 0x40 0x2008f 0x2008b (green from cell 5)
char RAM (bank 0): 0 of 262144 bytes differ vs frame 420, 0 vs frame 460
frame 420: CLUT 0 of 1024 dwords differ; tilemap 0 of 16384 dwords differ
frame 420: render: 3688 pixels drawn, 3688 lit (capture has 3688); 0 pixels differ, max channel delta 0
frame 460: CLUT 0 of 1024 dwords differ; tilemap 0 of 16384 dwords differ
frame 460: render: 4011 pixels drawn, 4011 lit (capture has 4011); 0 pixels differ, max channel delta 0
states differ in 14 dwords (probe 72 measured 14)
MATCH
```

Both screens come out of the port's own boot, and both are pixel-identical to their captures -
including the green, which `max channel delta 0` covers as strictly as the white.

The gap §24 left open - the K037122 registers being written by the check instead of by the port -
is closed in §25: `0x80002CE4` is ported, `bootSequence` runs it, and the check now compares the
register file against the dump instead of setting it.
## 25. The 2D register block (0x80002CE4)

§24 left one thing borrowed: the K037122 registers were written by the check, because the routine
that programs them had not been found. `probe73` finds it.

### 25.1 Who writes the register window

`probe73` taps `0x74000000-0x740000FF` and prints the frame and the CPU's `PC` for every store to
`+0x20`-`+0x3F`. The whole boot makes **24** register writes, and they come from three sites:

```
f213 pc=80002CE4 +30=EA2A0000 +30=00000000 +34=00000000 +34=000000C8 +2C=00000000
f213 pc=80002CE4 +20=FD700000 +20=00000E50 +24=00000000 +24=00001000 +28=10000000 +28=00000000
f213 pc=8005419C +30=00000000                      ; the console's char-bank select
f215 pc=8000481C +20=FD700000 +20=00000E50          ; the console's scroll refresh
```

So one site sets scroll, increments and window (`0x80002CE4`), the console selects the char bank, and
`0x8000481C` re-stores the scroll on each message. Nothing else touches the chip.

### 25.2 The routine

`0x80002CE4` is twelve halfword stores off `r3 = 0x74000000 - 0x4070`, and only two of them read
memory:

```
80002cec  li    r0,0x10000 / addic r0,r0,-0x15D6   ; 0x10000 - 0x15D6 = 0xEA2A
80002cf8  sth   r0,0x40A0(r3)                      ; 0x74000030 = 0xEA2A
80002d00  sth   r0,0x40A2(r3)                      ; 0x74000032 = 0     char bank 0
80002d08  sth   r0,0x40A4(r3)                      ; 0x74000034 = 0
80002d0c  sth   r5,0x40A6(r3)                      ; 0x74000036 = 0xC8
80002d18  sth   r0,0x40C6(r3)                      ; 0x74000056 = 0
80002d1c  sth   r0,0x409C(r3)                      ; 0x7400002C = 0
80002d10  lwz   r5,0x20(r6)                        ; r6 = [r2+0x0C] = the 2D config
80002d14  lwz   r4,0x24(r6)
80002d20  sth   r5,0x4090(r3)                      ; 0x74000020 = low16(cfg+0x20) = 0xFD70
80002d24  sth   r4,0x4092(r3)                      ; 0x74000022 = low16(cfg+0x24) = 0x0E50
80002d28  li    r6,0x1000
80002d2c  sth   r0,0x4094(r3)                      ; 0x74000024 = 0
80002d30  sth   r6,0x4096(r3)                      ; 0x74000026 = 0x1000
80002d34  sth   r6,0x4098(r3)                      ; 0x74000028 = 0x1000
80002d38  sth   r0,0x409A(r3)                      ; 0x7400002A = 0
```

which leaves exactly the dwords `probe 66` and `probe 72` read back at frames 420 and 460:
`0x20 = 0xFD700E50`, `0x24 = 0x00001000`, `0x28 = 0x10000000`, `0x2C = 0`,
`0x30 = 0xEA2A0000`, `0x34 = 0x000000C8`.

Its caller is `0x800067E0`, the tail of a routine that also runs a delay loop against
`0x80004778` (exit at 0x7D00), sets bit 1 of a comm word and then stores `0x0B` into `0x7D010069`.
That is why the block lands at frame 213 and not at the start of the boot.

### 25.3 Where the scroll comes from

`[r2+0x0C]` is a pointer into RAM, not a small-data address; `probe74` reads it over the boot:

```
f=210 r2=80247AA4 [r2+0C]=80250354  cfg+20=FFFFFD70 cfg+24=00000E50
f=213 ...                            cfg+20=FFFFFD70 cfg+24=00000E50
f=460 ...                            cfg+20=FFFFFD70 cfg+24=00000E50
```

Stable from before the block runs until after the screen. The block itself is a longer structure
(`+0x0C = 0061B7FD`, `+0x10 = 02000180`, `+0x14 = 02840028`, `+0x18 = 003001AC`, `+0x1C = 0006001A`,
`+0x20 = FFFFFD70`, `+0x24 = 00000E50`, `+0x28 = FFFA0001`, `+0x2C = 00600100`, `+0x30 = 00080019`),
but only these two fields are read by any routine ported here.

The two numbers are not arbitrary:

```
0xFFFFFD70 = -656    = -(41 << 4)
0x00000E50 =  3664   = 0x1000 - (27 << 4)
```

41 and 27 are `VISAREA`'s inset - the same two numbers `draw_roz`'s cliprect pre-advance adds back
(§21). So the config scrolls the layer 41 px left of its origin and 4096-432 px down, and the draw
puts it back at the top-left of the picture. The port keeps them as `TWO_D_CONFIG`.

The refresh `0x8000481C` reads the same two fields and stores only those two halfwords; the console
calls it from `0x8005422C`, i.e. once per message.

### 25.4 What the boot produces now

`bootSequence` runs the block as `BOOT_2D_REGISTERS` (call site `0x800067E0` -> `0x80002CE4`) before
the console, and the console step runs the refresh. `tools/verify-console.mjs` no longer writes a
register: it compares the thirteen halfwords the block writes against `dumps/f420_regs.hex`, then
renders from whatever the boot left in the register file.

```
boot: init-5-of-16, 5 steps, 10 unported, screen from 0x8005419c -> 0x80053958
K037122 registers the boot wrote (13 halfwords): 0 differ from frame 420
  dwords: 0x20=fd700e50 0x24=00001000 0x28=10000000 0x2c=00000000
          0x30=ea2a0000 0x34=000000c8 (scroll from 0x80250354)
  registers 0x00-0x3F not covered by that routine: +0 +2 +4 +6 +8 +a +c +e +16
                 (another routine writes these)
char RAM (bank 0): 0 of 262144 bytes differ vs frame 420, 0 vs frame 460
frame 420: CLUT 0 of 1024, tilemap 0 of 16384, render 3688 pixels, 0 differ, max delta 0
frame 460: CLUT 0 of 1024, tilemap 0 of 16384, render 4011 pixels, 0 differ, max delta 0
states differ in 14 dwords (probe 72 measured 14)
MATCH
```

The nine noticed-but-uncovered halfwords at `+0`-`+0xE` and `+0x16` are the chip's other registers
(the ones `probe 72` shows as `0283/0027`, `002D/002F`, `01AB/0005`, `000C/0019`, `03FA`). They are
written by some routine this port has not ported, and nothing in the text screen reads them: the
renderer uses `0x20`, `0x24`, `0x28`, `0x30` and `0x34` only.
## 26. The window block (0x80002D50) and the one register the chip owns

§25 closed registers 0x20-0x56. What was left at 0x00-0x0E looked like a second routine, and it is -
plus one register that is not memory at all.

### 26.1 Who writes 0x00-0x1F

`probe75` is `probe73` with the window moved down: every store to `0x74000000-0x7400001F`, with frame
and PC. The whole boot writes 0x00-0x1F **eight** times, all at frame 213, all from one PC:

```
f213 pc=80002D50 +00=02830000 +00=00000027   +04=002D0000 +04=0000002F
f213 pc=80002D50 +08=01AB0000 +08=00000005   +0C=000C0000 +0C=00000019
```

`0x80002D50` is sixteen instructions after `0x80002CE4` (the block §25 ported), and its caller is the
same routine: `0x800067AC` calls this one, `0x800067E0` calls that one.

### 26.2 What it computes

It reads eight *signed* halfwords out of the same 2D config (`r10 = [r2+0x0C]`) and stores
differences of them, plus one literal:

```
80002d58  lha   r3,0x18(r10)     r3  = cfg+0x18
80002d5c  lha   r5,0x14(r10)     r5  = cfg+0x14
80002d60  lha   r7,0x16(r10)     r7  = cfg+0x16
80002d64  addic r12,r3,-1        r12 = cfg+0x18 - 1
80002d68  subc  r3,r5,r3         r3  = cfg+0x14 - cfg+0x18
80002d6c  addic r11,r5,-1        r11 = cfg+0x14 - 1
80002d74  lha   r31,0x1A(r10)
80002d78  lha   r5,0x10(r10)     r5  = cfg+0x10
80002d7c  subc  r3,r3,r7         - cfg+0x16
80002d80  subc  r3,r3,r5         - cfg+0x10
80002d84  addic r6,r7,-1         r6  = cfg+0x16 - 1
80002d8c  li    r7,0x446
80002d90  sth   r7,0x40C4(r8)    0x74000054 = 0x0446
80002d94  sth   r11,0x4070(r8)   0x74000000 = cfg+0x14 - 1
80002d98  addic r3,r3,1
80002d9c  sth   r6,0x4072(r8)    0x74000002 = cfg+0x16 - 1
80002da0  sth   r3,0x4074(r8)    0x74000004 = that difference + 1
80002da4  lha   r9,0x12(r10)
80002dac  lha   r0,0x1E(r10)
80002db0  sth   r12,0x4076(r8)   0x74000006 = cfg+0x18 - 1
80002db4  lha   r3,0x1C(r10)
80002db8  subc  r5,r31,r0        r5 = cfg+0x1A - cfg+0x1E
80002dbc  sth   r4,0x4078(r8)    0x74000008 = cfg+0x1A - 1
80002dc0  subc  r4,r5,r3         - cfg+0x1C
80002dc4  addic r3,r3,-1
80002dc8  subc  r4,r4,r9         - cfg+0x12
80002dcc  sth   r3,0x407A(r8)    0x7400000A = cfg+0x1C - 1
80002dd4  sth   r4,0x407C(r8)    0x7400000C = that difference
80002dd8  sth   r0,0x407E(r8)    0x7400000E = cfg+0x1E - 1
```

With the config `probe74` read (`+0x10 = 0x0200`, `+0x12 = 0x0180`, `+0x14 = 0x0284`,
`+0x16 = 0x0028`, `+0x18 = 0x0030`, `+0x1A = 0x01AC`, `+0x1C = 0x0006`, `+0x1E = 0x001A`) the eight
stores come out `0x0283 0x0027 0x002D 0x002F 0x01AB 0x0005 0x000C 0x0019` and `0x0446` at 0x54 -
which is what both register dumps hold. What the numbers *mean* is not established; they are a
rectangle with two increments folded in, and the port reproduces the arithmetic rather than the
intent.

### 26.3 0x14 is not RAM

The one thing no routine writes is the dword at 0x14, and it is not a gap: `k037122.cpp` answers it
from a constant.

```
uint32_t k037122_device::reg_r(offs_t offset)
{
    switch (offset)
    {
        case 0x14/4:
            return 0x000003fa;
    }
    return m_reg[offset];
}
```

So a read of 0x14 is `0x000003FA` whatever was written there, and halfword-wise the port's file must
answer `0x14 = 0x0000` and `0x16 = 0x03FA`.

That second halfword is the one `FUN_000540E4` polls:

```
80054100  lhz   r0,0x4086(r30)   ; 0x74000016
80054108  cmpli r0,0x03F7        ; waiting for 0x3F7
80054114  beq   0x80054138       ; got it -> exit
80054130  cmpli r0,0x03F7
80054134  bne   0x80054118       ; not yet -> keep going, 0x9C400 ticks at most
```

The device never returns 0x3F7, so that loop always runs to its timeout and calls `0x80053FAC` on
every pass. The port used to answer **0x3F7** at 0x16 to make the poll take its early exit;
`k001604-map.md` §9 even said the value came from a tap, "the hardware is being made to behave as the
port will, not as MAME's driver does". That was an assumption dressed as a measurement, and this
section replaces it: the port now returns 0x03FA, which is what the chip does, and the poll times
out exactly as it does on MAME. Nothing else in the port runs that loop, so no ported behaviour
changes - the register file simply matches the machine's.

### 26.4 Result

`BOOT_2D_WINDOW` (`0x800067AC` -> `0x80002D50`) runs before `BOOT_2D_REGISTERS` in `bootSequence`, and
`tools/verify-console.mjs` now compares **all 32 halfwords of 0x00-0x3F** instead of skipping what it
thought was uncovered:

```
K037122 registers 0x00-0x3F (32 halfwords): 0 differ from frame 420
  0x00-0x14: 0x00=02830027 0x04=002d002f 0x08=01ab0005 0x0c=000c0019 0x14=000003fa
  0x20-0x34: 0x20=fd700e50 0x24=00001000 0x28=10000000 0x2c=00000000 0x30=ea2a0000 0x34=000000c8
char RAM (bank 0): 0 of 262144 bytes differ vs frame 420, 0 vs frame 460
frame 420: render 3688 pixels, 0 differ, max channel delta 0
frame 460: render 4011 pixels, 0 differ, max channel delta 0
MATCH
```

`f420_regs.hex` and `f460_regs.hex` are byte-identical, so one comparison covers both screens. The
boot reports `window=9w block=12w` writes and lists `0x800067AC` and `0x800067E0` among the addresses
it ran.
## 27. The CG handover (0x80006720), the sixth init step

The boot stood at `init-5-of-16` with ten init calls unported. This section takes the next one.

### 27.1 Which call, and why that one

The whole init block, disassembled from `0x80002210`:

```
8000223c  lbz  r3,0x60(r30)     ; r30 = [r2+4], the global block
80002240  lbz  r4,0x61(r30)
80002244  lbz  r5,0x62(r30)
80002248  lbz  r6,0x63(r30)
8000224c  lbz  r7,0x64(r30)
80002250  lbz  r8,0x65(r30)
80002254  bl   0x8004E2D4       ; six settings bytes into a RAM structure
80002258  bl   0x80042E94
8000225c  bl   0x80050A28       ; the 2D init (ported)
80002260  lbz  r0,0x010A(r30)
80002264  extsb r3,r0
80002268  bl   0x8000D2DC
8000226c  bl   0x800A6AF4
80002270  lbz  r0,0x000E(r30)
80002274  cmpi r0,0
80002278  beq  0x80002284
8000227c  li   r0,1
80002280  stw  r0,0x002C(r30)   ; global+0x2C
80002284  bl   0x800891C4
80002288  bl   0x800282D0
8000228c  bl   0x8004FAF4
80002290  bl   0x800506D8
80002294  bl   0x80006720       ; <- this one
80002298  sync
8000229c  bl   0x80001158
```

`0x80002254` comes first in execution order, and it is deliberately *not* the one taken here:
`0x8004E2D4` is a six-argument helper that fills a RAM structure hanging off `[r2+0x564]`
(`stb r4,0x0002(r3)`, `stb r5,0x0003(r3)`, `stbu r4,0x0010(r11)` and so on). It touches no device,
and the structure it fills has no model in the port and no dump to check it against, so porting it
would produce nothing observable - which is not the same as producing nothing useful, but it is not
this step either.

`0x80002294` reaches `0x80006720`, thirteen instructions that write two devices the port already
models: the CG control register and the K037122's register 0x12.

### 27.2 The routine

```
80006720  lwz  r4,0x0004(r2)      ; the global block
80006724  li   r3,0x7D010000
80006728  lbz  r0,0x000B(r4)      ; the CG control byte
8000672c  li   r5,0x74000000
80006730  andi. r0,r0,0x00CF      ; clear bits 4 and 5
80006734  addic r3,r3,0x2F70      ; 0x7D012F70, biased back to 0x7D010000
80006738  stb  r0,-0x2F69(r3)     ; 0x7D010007 = byte & 0xCF
8000673c  addic r5,r5,-0x4070     ; 0x73FFBF90
80006740  li   r0,0
80006744  sth  r0,0x4082(r5)      ; 0x74000012 = 0
80006748  lbz  r4,0x000B(r4)      ; re-read the byte
8000674c  stb  r4,-0x2F69(r3)     ; 0x7D010007 = byte again
80006750  sync
80006754  blr
```

A masked pulse on the CG control register with the 2D chip's register 0x12 cleared in between:
bits 4-5 of the control byte drop for the duration, then the byte goes back. The two `stb`s are
`0x7D012F70 - 0x2F69 = 0x7D010007`, and the `sth` is `0x73FFBF90 + 0x4082 = 0x74000012`.

Register 0x12 is the low half of the 0x10 dword, which `probe 66` and `probe 72` both hold as zero,
so the clear leaves the register file where the machine has it - the boot's 0x00-0x3F comparison
still reports 0 differences.

### 27.3 What the evidence is, and what it is not

`probe76` tried to measure the two `0x7D010007` stores with a write tap on
`0x7D010000-0x7D0100FF`. The tap fires, but for firmware at `0xFF000874` - 396 721 writes, none of
them worth anything here; filtered to the game's own PC range it recorded **nothing** from the game.
So the CG control window is not a tapped device handler in MAME's map the way the `0x7400xxxx`
registers are, and **the values in this step come from the disassembly, not from a tap**. That is
stated plainly because the last three steps all had tap evidence and this one does not.

What *is* measured is the byte the routine reads. `probe77` samples `[global+0x0B]` over the boot:

```
f=150 +08=00 +09=00 +0A=00 +0B=00
f=210 +08=C0 +09=00 +0A=00 +0B=C0
f=213 +08=C0 +09=00 +0A=00 +0B=C0
f=420 +08=C0 +09=00 +0A=00 +0B=C0
```

and `dumps/ram.bin` agrees: `0xC0` at that byte.

### 27.4 The gap this exposes, named precisely

The port has `global+0x0B = 0`, so its handover stores `0x00` where the machine stores `0xC0`. The
writer is not ported: a scan for `stb ..,0x0B(..)` gives 21 sites, and the one that sets these bits
is `FUN_00006640`:

```
80006670  lbz  r0,0x000B(r4)
80006674  and  r5,r31,0x00000001
80006678  andi. r0,r0,0x00CF        ; clear bits 4-5
8000667c  stb  r0,0x000B(r4)
80006680  lbz  r0,0x000B(r4)
8000666c  rlwinm r6,r31,4,0xFFFFFFF0 ; r6 = arg << 4
80006688  or   r0,r0,r6
8000668c  stb  r0,0x000B(r4)         ; global+0x0B = (byte & 0xCF) | (arg << 4)
```

with `arg = 0xC` giving `0xC0`. Nothing the port verifies reads that byte: the CG control register
is not compared, and neither the 2D layer nor the console looks at it. So the step is faithful to
the routine and the residue sits one level up, in a routine that is still unported.

### 27.5 What the boot produces now

```
init-6-of-16 complete=false steps=6 unported=9 next=0x80002254
step 0x80002294 -> 0x80006720: cgControl { before: 0, masked: 0, restored: 0 }, register12: 0
gaps: 80002268 8000226c 80002284 80002288 8000228c 80002290
```

`tools/verify-console.mjs` is unchanged and still passes at the same numbers:

```
boot: init-6-of-16, 6 steps, 9 unported, screen from 0x8005419c -> 0x80053958
K037122 registers 0x00-0x3F (32 halfwords): 0 differ from frame 420
char RAM (bank 0): 0 of 262144 bytes differ vs frame 420, 0 vs frame 460
frame 420: render 3688 pixels, 0 differ, max channel delta 0
frame 460: render 4011 pixels, 0 differ, max channel delta 0
MATCH
```

and `tools/compare-frame.mjs` still reports 0 differing pixels. The step reports its own six gaps
rather than letting the sequence look contiguous: `0x80002268`, `0x8000226C`, `0x80002284`,
`0x80002288`, `0x8000228C`, `0x80002290` are the calls the ROM makes between the 2D init and this one.

## 28. What actually sets `global+0x0B = 0xC0` (0x80006810, not an argument to `FUN_00006640`)

### 28.1 The ask, and what the disassembly says

The request was to port `FUN_00006640` and whatever calls it with argument `0xC`, so that
`global+0x0B` becomes `0xC0` and the handover carries it to the CG control register. Disassembling
the five call sites shows that **no caller passes `0xC`**, and that `0xC0` could not come from that
argument anyway:

    FUN_00006640:  global+0x0B = (byte & 0xCF) | ((arg2 << 4) & 0xF0)

`0xCF` keeps bits 6-7 and the shift only reaches bits 4-5, so the routine can set `0x20` but never
`0xC0`. The byte is set by a different routine, `0x80006810`, and `FUN_00006640` only *publishes*
it: `0xC0 & 0xCF = 0xC0`, unchanged, which is exactly what the mask is for.

### 28.2 `FUN_00006640` and its five call sites

    8000664C  stw  r31,0x8(descriptor)   ; [[r2+8]] = arg1
    80006658  bl   0x80001378            ; r3 = mfdcr exier
    80006660  and  r3,r29,0xFFFFFFEF     ; clear bit 4 (external interrupt enable)
    80006664  bl   0x80001380            ; mtdcr exier
    80006670  lbz  r0,0x0B(global)
    80006678  andi. r0,r0,0x00CF
    8000667C  stb  r0,0x0B(global)
    80006680  lbz  r0,0x0B(global)
    80006688  or   r0,r0,r6              ; r6 = (arg2 << 4) & 0xFFFFFFF0
    8000668C  stb  r0,0x0B(global)
    800066A0  stw  r30,0x0(descriptor)
    800066A8  stb  r10,-0x2F69(r6)       ; 0x7D010007 = global+0x0B
    800066AC  stw  r5,0x8(cfg)           ; cfg+0x08 = arg2 & 1
    800066B0  bl   0x80001380            ; EXIER restored

The five sites, and what they pass: `0x80053980` (2), `0x80053A00` (the value saved from `[r1+0x40]`),
`0x800542D8` (2), `0x8005434C` (saved), `0x800A9D84` (0). Two of them pass 2 and two a saved value
that `0x80006624` returned from `cfg+0x08`, which is `arg2 & 1` - so `0` or `1`. `0xC` appears
nowhere, which is why the port could not reach `0xC0` that way.

### 28.3 The writer: `0x80006810`, store at `0x80006940`

A scan of every store to byte `0x0B` of the `+0x08` word found one preceded by an `ori` of `0xC0`:

    80006904  ori  r9,r26,0xC0
    80006940  stb  r9,0x0B(global)

`r26` is the mode, chosen three instructions' worth of compares earlier and forced by three branches:

    80006870  cmpi cr1,r26,0x0F / 800068B4 beq -> r26 = 0x0C   (0x80006928)
    800068B4  beq  cr1,0x80006928
    800068B8  beq  0x80006920      ; cmpi r26,0x18 -> r26 = 0x00
    800068BC  bne  cr6,0x800068C4  ; cmpi cr6,r26,0x1F
    800068C0  li   r26,0x04

The boot's call site passes `0x18`, so the second branch is taken, `r26 = 0`, and the byte is
`0x00 | 0xC0 = 0xC0`. The same routine then raises bit 5 for the hardware write:

    80006948  sth  r4,0x32(cfg)
    8000694C  li   r4,0x7D010000
    80006950  ori  r3,r3,0x20             ; r3 = global+0x0B
    8000695C  stb  r3,-0x2F69(r26)        ; 0x7D010007 = 0xC0 | 0x20 = 0xE0

`0x80006810` has exactly one caller, `0x800A9D74`.

### 28.4 The call site's ten literals, and the arithmetic they feed

    800A9D54  li r3,0x200   ; 800A9D58 li r4,0x180   ; 800A9D5C li r5,0x18   ; 800A9D60 li r6,0x284
    800A9D64  li r7,0x28    ; 800A9D68 li r8,0x30    ; 800A9D6C li r9,0x1AC  ; 800A9D70 li r10,6
    800A9D3C  stw r9,0x3C(r1)   ; 0xFFFFFD70 (scroll X)    800A9D40 stw r7,0x40(r1)  ; 0x0E50 (scroll Y)
    800A9D44  stw r8,0x44(r1)   ; 0xFFFFFFFA               800A9D48 stw r10,0x48(r1) ; 1
    800A9D4C  stw r11,0x38(r1)  ; 0x1A                     800A9D50 stw r12,0x4C(r1) ; 0x19
    800A9D74  bl 0x80006810
    800A9D84  bl 0x80006640     ; (global+0x308, 0) - publishes the 0xC0 the call above left
    800A9D8C  bl 0x800065E4     ; (0) - `(byte & 0xFE) | 0`, same 0xC0
    800A9D90  bl 0x80006768     ; the 2D register blocks

`0x80006810` computes the config's two derived fields the same way over and over:

    rows    = (0x200 + 0x3F) >> 6              = 8        -> cfg+0x30
    columns = (0x180 + 0x0F) >> 4              = 24
    half    = (8 * 24) >> 1                    = 96       -> cfg+0x2C (0x0060)
    scaled  = 0x800 - ((0x1FF - 3*96) << 4)    = negative -> cfg+0x2E = 0x100

which is `probe 74`'s dump field for field: `+0x10 = 02000180`, `+0x14 = 02840028`,
`+0x18 = 003001AC`, `+0x1C = 0006001A`, `+0x20 = FFFFFD70`, `+0x24 = 00000E50`, `+0x28 = FFFA0001`,
`+0x2C = 00600100`, `+0x30 = 00080019`. Those are also the constants `TWO_D_CONFIG` had been carrying
since §26: they are this routine's output, not free parameters.

### 28.5 The port: `port/src/cg-view.js`

- `applyCgMode` is `FUN_00006640` - mask, mode bits, descriptor, `cfg+0x08`, CG control, EXIER.
- `configureView` is `0x80006810`'s store section, driven by `CG_VIEW_ARGS` (the call site's literals),
  including the three-way mode selector, the derived fields and the `| 0xC0` store. It compares the
  fields it computes with `TWO_D_CONFIG` and reports `matchesTwoDConfig`.
- `bootSequence` runs it after `ledsOff` and before the init steps, because `probe 77` reads
  `global+0x0B = 0xC0` from frame 210 on - before the init calls, and three frames before the
  handover at 213.

### 28.6 What the boot reports now

    CG view (0x800A9D74 -> 0x80006810): global+0x0B 0x00 -> 0xC0, CG control 0xE0, config agrees with probe 74
    CG handover (0x80002294): before 0xC0, masked 0xC0, restored 0xC0; CG control writes 0xE0 -> 0xC0 -> 0xC0 -> 0xC0 -> 0xC0
    CG MATCH
    ... 0 differing registers, 0 of 262144 char bytes, 3688/4011 pixels drawn, 0 differing
    MATCH

The mask line is worth reading twice: `before 0xC0, masked 0xC0` is the handover's `& 0xCF` leaving
bits 6-7 alone, which is why `FUN_00006640` could never have produced them. `tools/compare-frame.mjs`
still reports 0 differing pixels.

### 28.7 Not ported, and stated as such

- `0x80006960-0x800069D0`: three waits of `0x7D00` timebase ticks with `0x80004778` between them.
- `0x780C7EC0`: the CG shared-RAM word they write `0`, `0` and `1` through.
- `0x80001378`/`0x80001380`: EXIER bit 4. The port has no DCR file and models no interrupts, so
  `applyCgMode` computes and reports the masked and restored values without performing the DCR access.

## 29. The screen record (0x8004E2D4), the seventh init step

### 29.1 Which call

`0x80002254` - the first call `§27` passed over, and the first one `bootSequence` still reported as
unported (`next=0x80002254`). Its arguments are the six bytes of the global block immediately before
it:

    8000223c  lbz  r3,0x60(r30)     ; r30 = [r2+4] = 0x80250004
    80002240  lbz  r4,0x61(r30)
    80002244  lbz  r5,0x62(r30)
    80002248  lbz  r6,0x63(r30)
    8000224c  lbz  r7,0x64(r30)
    80002250  lbz  r8,0x65(r30)
    80002254  bl   0x8004E2D4

### 29.2 The routine

28 instructions, two exits, one loop of two iterations. Full listing in
`port/src/screen-record.js`; the shape is:

- `arg1 == 0` fills the record, `arg1 != 0` stores one zero byte at `+0x02` and returns
  (`8004E2E8`/`8004E2EC`).
- The header: `+0x02 = arg3`; `+0x00 = 1` and `+0x01 = (arg5 == arg6)` only when `arg2 == 1`,
  otherwise both 0; `+0x03 = arg4`, rewritten to `arg3` when `arg4 == 0`; `+0x04 = 0`; `+0x14 = 0`.
- Two 0x10-byte entries at `+0x05` and `+0x15`, built by the `bdnz` loop with `ctr = 2`: a byte set
  to 0, a value (`arg5` then `arg6`), two table bytes, three `0xFF` markers, two zeros. Six bytes per
  entry (`+0x0A`, `+0x0B`, `+0x0F` and their second-entry twins) are never written at all.

### 29.3 What it touches

**No hardware.** Every store is into the 0x28-byte record at `[r2+0x564]`, and its only reads are the
record, the six arguments and the table. The addresses, established from the dump:

    r2                    = 0x80247AA4   ([r2+0x0C] holds 0x80250354, the 2D config pointer)
    [r2+0x04]             = 0x80250004   the global block
    [r2+0x564] = 0x803009FC              the record
    [r2+0x568] = 0x8017DCE0              the pair table

`probe 78` shows `[r2+0x564]` still holding `0x80010080` at frame 200 and `0x803009FC` from 205 on,
so the pointer itself is initialised during the boot - worth knowing before trusting the dump's
value at frame 420.

### 29.4 The table

    0x8017DCE0:  10 01 0F 01 0E 01 0D 01 0C 01 0B 01 0A 01 09 01
                 08 01 07 01 06 01 05 01 04 01 03 01 02 01 01 01

16 pairs, `table[2v] = 0x10 - v` and `table[2v+1] = 1`. Stored as the measured bytes.

### 29.5 The measurement

`probe 78` (`tools/mame0289/probe78.lua`, `run78.log`) prints the record and `global+0x60..0x6A` at
sixteen frames. The fill lands between 480 and 490 - not at 210 with the rest of the init block:

    f=480 global+60=0000000000000000000000 record= 00000000... (all zeros)
    f=490 global+60=000002020F0F0000000014 record= 000002020000000F01010000FFFFFF00FFFF
                                                    00000000000F01010000FFFFFF00FFFF000000000000
    f=600 record+4 = 01 (the later writer 0x8004E3D8, not this routine)

So at the fill the six arguments are `00 00 02 02 0F 0F`, and the resulting record is 40 bytes.

### 29.6 The port, and what the boot produces

`port/src/screen-record.js` ports the routine store for store; `bootSequence` runs it as its seventh
step at `0x80002254`, reading the six bytes from `state.global`, and `createSettingsState` now carries
the record as `state.record` (0x28 bytes).

    stage: init-7-of-16, 7 steps, 8 unported, next 0x80002258
    record step: [{at: 5, value: 0, tableIndex: 0, pair: [16,1]}, {at: 21, value: 0, tableIndex: 0, pair: [16,1]}]
    boot    000000000000000010010000FFFFFF00FFFF00000000000010010000FFFFFF00FFFF000000000000

`tools/verify-console.mjs` replays the probe's measured arguments into a fresh record and compares
with the machine's frame 490 bytes:

    replay  000002020000000F01010000FFFFFF00FFFF00000000000F01010000FFFFFF00FFFF000000000000
    machine 000002020000000F01010000FFFFFF00FFFF00000000000F01010000FFFFFF00FFFF000000000000
    RECORD MATCH

The rest of the run is unchanged: registers 0 differ, char RAM 0/262144, 3688 and 4011 pixels drawn,
0 differing, states 14 dwords, `CG MATCH`, `MATCH`, exit 0; `tools/compare-frame.mjs` 0 pixels.

### 29.7 What still separates the boot's record from the machine's

The boot's own record is filled from `00 00 00 00 00 00`, because **nothing in the port writes
`global+0x60..0x6A` yet**. `applySettingsRecord` (the port's `0x80052F10`) builds the 0x38-byte live
record on its stack and flushes it to the NVRAM; disassembling its tail (`0x80053050`-`0x80053078`)
shows it writes only that stack record and returns, so the copy into `global+0x60..` is a different
routine, still unported. That is the concrete reason the boot's record has `0x10 0x01` pairs (table
index 0) instead of `0x01 0x01` (index 30), and it is the next thing to close rather than a defect in
this step.

This section also corrects `§27.1`, which said the structure this routine fills had "no dump to check
it against" - it did not, until `probe 78` printed it at sixteen frames around the fill.

## 30. The record into the global block (0x800474B8): why `global+0x60..0x6A` was always zero

### 30.1 Finding it

`§29.7` left the boot filling the screen record from zeros because nothing wrote `global+0x60..0x6A`.
The writer was found by scanning the image for `stb` with a displacement of `0x60..0x6A` and grouping
the hits:

    77 stb to +0x60..+0x6A
    cluster 0x80047718-0x8004780C disps 60 61 62 63 64 65 67 6A     <- this one
    cluster 0x800525DC-0x8005268C disps 60 61 62 63 64 65 66        } stack records
    cluster 0x800527EC-0x8005295C disps 60 61 62 63 64 65 66        } ([r1+0x60]..)
    cluster 0x80052FB0-0x8005304C disps 60 61 62 63 64 65 66 67     }

Only the first writes `+0x67` and `+0x6A`, which are two of the bytes probe 78 measured, and its base
register is `[r2+4]` (`800474D8  lwz r3,0x0004(r2)`), the global block. The entry is `0x800474B8`
(`stwu` then `mfspr r0,lr`), and it has exactly one caller:

    80046660  bl  0x800469a0      ; the 0x38-byte live record onto the stack at [r1+0x40]
    80046668  bl  0x800474b8      ; record -> global

`0x80046658` is the port's step 3 (`0x8000222C`), so the call belongs inside a step the boot already
runs - it was simply not modelled.

### 30.2 The routine

A long run of `lbz [r1+0x40+i]` -> `cmpli` -> `stb` -> `ble` triples over `global+0x59..+0x7E`,
`global+0x10A` and a halfword block at `[r2+0x218]+0x80..0x88`. The eight fields the screen record
reads back out, each with its exact rule:

    80047770  +0x60 = rec[0x14],  > 1            -> 0
    80047788  +0x61 = rec[0x15],  > 1            -> 0
    800477d0  +0x62 = rec[0x18],  < 1 or > 0x10  -> 2      (blt, then ble 0x10)
    800477f0  +0x63 = rec[0x19],  < 1 or > 0x10  -> 2
    800477a0  +0x64 = rec[0x16],  > 0x1F         -> 0x0F
    800477b8  +0x65 = rec[0x17],  > 0x1F         -> 0x0F
    80047728  +0x67 = rec[0x11],  > 2            -> 0
    80047710  +0x6a = rec[0x10],  > 0x1E         -> 0x14
    80047740  +0x6b = rec[0x12],  > 1            -> 1
    80047758  +0x6c = rec[0x13],  > 1            -> 1

Ported in `port/src/global-settings.js` as a rule table (`GLOBAL_SETTINGS_FIELDS`) and
`applyRecordToGlobal`, called from step 3's detail at `0x80046668`.

### 30.3 The blank record, and what that rests on

Probe 78's frame 490 bytes are `00 00 02 02 0F 0F 00 00 00 00 14` at `global+0x60..+0x6A`. Two
things about how they get there had been stated wrongly, and both are settled by the images rather
than by the outputs:

* `0xFF` is **not** this machine's blank NVRAM. The factory image `gk713ka_m48t58y.35d` sets only
  bytes 0x00-0x0F ("GK713" plus the 8-byte board ID) and is **zero** from 0x10 through the RTC
  registers at 0x1FF0. So the port's NVRAM blank is `0x00` (`timekeeper.js`), and the RAM the four
  `0x800469A0` copies fill starts zero for the same reason (`nvram-settings.js`).
* The measured bytes are not necessarily fallbacks. The image MAME saved for this cab,
  `nvram/thrilldgkk/m48t58` (1334 bytes different from the factory file), holds record `0x20-0x57` as

      03 00 00 00 01 01 0F 00 02 01 01 00 00 00 00 80 14 00 01 01 00 00 0F 0F 02 02 86 A0 ...

  so `rec[0x10..0x19]` = `14 00 01 01 00 00 0F 0F 02 02`: every one inside its range, and every one
  equal to the fallback its rule takes when a value is out of range. The saved record and a record
  of `0xFF` therefore agree on every byte `global+0x60..+0x6C` receives, and probe 78 cannot tell
  them apart.

The record the port's boot clamps is the cabinet's own. `0x800469A0` reads NVRAM 0x20 into a stack
copy, so the port reads it too (`readSettingsRecord`), and there is no `0xFF` buffer standing in for
it any more. `[r2+1316]` turned out not to be a record at all: probe 79 reads it as the RAM mirror of
the whole 8 KB image (`474B373133` = "GK713" at its start). §31 has the measurement, the routine at
`0x80002228` and what its defaults actually are.

### 30.4 What the boot produces now

`tools/verify-console.mjs`, exit 0, with the boot's own bytes compared against probe 78 directly:

    screen record (0x80002254 -> 0x8004E2D4): step ran, filled, args 000002020F0F
      boot    000002020000000F01010000FFFFFF00FFFF00000000000F01010000FFFFFF00FFFF000000000000
      machine 000002020000000F01010000FFFFFF00FFFF00000000000F01010000FFFFFF00FFFF000000000000  (probe 78, frame 490)
      global  000002020F0F0000000014  (probe 78, frame 490)
      replay  000002020000000F01010000FFFFFF00FFFF00000000000F01010000FFFFFF00FFFF000000000000  (0x8004E2D4 alone, the six measured args)
    RECORD MATCH
    MATCH

The `replay` line is kept only as a second, independent check of `0x8004E2D4`; the check that gates the
run is the boot's own record. The rest is unchanged: registers 0 differ, char RAM 0/262144, 3688 and
4011 pixels, 0 differing, states 14 dwords, `CG MATCH`; `compare-frame.mjs` 0 pixels.

With the cabinet's record in the NVRAM the presence test finds no `0xFF` field and returns 0, so the
boot skips `0x80002228` - which is what probe 79 measured the machine doing - and the stage moves to
`init-8-of-17` with the writer recorded as `ran: false`:

    stage: init-8-of-17 | steps: 8 | unported: 0x80002258 0x80002268 0x8000226c 0x80002284
                                       0x80002288 0x8000228c 0x80002290 0x8000229c

### 30.5 What of the routine is not ported

Named in `applyRecordToGlobal`'s `detail.unported`, not modelled:

- `0x80047520-0x800476E0`: `global+0x70..+0x7E` from `rec[0x03..0x0C]`, several of them using the
  previous value of `global+0x51` and the `cntlzw`/`subfe` idioms rather than a plain range check.
- `0x800476E4-0x8004770C`: `global+0x59..+0x5F`.
- `0x80047810`: `global+0x10A` from `rec[0x1C]` (signed, kept only in 0..3).
- `0x80047830`: `global+0x7E` from `rec[0x26]` and the halfword block at `[r2+0x218]+0x80..0x88`.

None of those bytes is read by any step the port runs, which is why they are listed rather than
guessed at; they would need their own measurement before being added.

## 31. The settings record's real source, and what `0x80052554` is

### 31.1 The routine at 0x80002228 is the settings screen, not a default-settings writer

`0x80002228` calls `0x80052554`, and `0x80052554` is the service settings screen. Its record half,
disassembled from the image:

    8005256c  li r3,0x20 / li r4,0x38 / addic r5,r1,0x40 / bl 0x800469A0   ; NVRAM 0x20 -> [r1+0x40]
    8005257c  lbz r4,0x60(r1) ... lbz r10,0x66(r1)                        ; record 0x20..0x26
    80052588  cmpli cr3,r4,0xff ...                                       ; one test per field
    800525d4  bne cr3,0x800525ec                                          ; set -> leave it alone
    800525d8  stw r23,0x78(r1) / stb r24,0x60(r1)   ; rec[0x20] = 1       if it was 0xFF
    80052600  stw r24,0x78(r4) / stb r23,0x61(r1)   ; rec[0x21] = 0
    80052620  stw r11,0x78(r4) / stb r23,0x62(r1)   ; rec[0x22] = 0
    8005263c  stw r31,0x78(r4) / stb r24,0x63(r1)   ; rec[0x23] = 1
    80052654  stw r9,0x78(r4)  / stb r24,0x64(r1)   ; rec[0x24] = 1
    8005266c  stw r10,0x78(r4) / stb r24,0x65(r1)   ; rec[0x25] = 1
    80052684  stw r11,0x78(r4) / stb r23,0x66(r1)   ; rec[0x26] = 0

and then the list terminator, the menu state and the flush every return path goes through:

    800525b4  stw r23,0x04(r25)   ; [r2+0x608]+4 = the selected row
    80052694  stw r4,0x00(r25)    ; [r2+0x608]+0 = the unset count + 1
    800526a0  stw r12,0x78(r4)    ; 7 terminates the index list at [r1+0x78]
    80052990  li r3,0x20 / li r4,0x38 / addic r5,r1,0x40 / bl 0x800469DC

So the routine writes seven bytes, only where the record says "not set". It does not touch record
0x00-0x1F or 0x27-0x37 at all, and it chooses no value for them.

Everything from `0x800526A4` to `0x80052988` is the screen: `0x80054278` and `0x800540E4` (setup and
input scan), `0x800529CC` (the seven rows, drawn out of the slot table at `[r2+0x62C]`),
`0x800547A8`/`0x80054764`/`0x80054524` (text), `0x80052744`-`0x800527B0` (port 0 at `0x7D000000`, key
edges and cursor movement), `0x800527E0`-`0x80052960` (the seven row toggles), and `stb` triples into
`0x7D010006` for the lamp byte. The port has no service screen and no input, so that half is named in
`applyDefaultSettings`'s `unported` rather than modelled.

### 31.2 Probe 79: the cabinet never reaches it

`probe79.lua` reads the pointer at `[r2+1316]` (0x80247AA4 + 0x524 = 0x80247FC8), the 0x38 bytes it
points at, and NVRAM 0x20, at sixteen frames across the boot:

    f=150  liveptr=00000000                          nvrec=0300000001010F0002...
    f=205  liveptr=802FDD74 live=0000... (zeros)     nvrec=0300000001010F0002...
    f=420  liveptr=802FDD74 live=474B3731330000...   nvrec=0300000001010F0002...
    f=600  liveptr=802FDD74 live=474B3731330000...   nvrec=0300000001010F0002...

* `[r2+1316]` is not a 0x38-byte record: it is the RAM mirror of the whole 8 KB image
  (`47 4B 37 31 33` = "GK713" at its start), and `0x800469A0` adds the NVRAM offset to it when it
  copies. That is why each caller takes its own 0x38-byte copy out of it, and why `[r2+1316]+0x20`
  is the record.
* NVRAM 0x20 reads the same `03 00 00 00 01 01 0F 00 02 01 01 ...` at frame 150 and at frame 600: no
  settings write happens during the boot. Its record 0x20-0x26 is `01 00 00 01 01 04 00`, with no
  `0xFF`, so `0x80052E78` returns 0 and `80002220 beq 0x8000222C` skips `0x80052554` altogether.

MAME rewrote its NVRAM file at the end of the run and the bytes are identical, which is the same
statement from the other side.

### 31.3 What the port does now

* `readSettingsRecord` (`nvram-settings.js`) is `0x800469A0` with `r3 = 0x20`, `r4 = 0x38`, and the
  routines that read the record use it: `applySettingsRecord` (`0x80052F10`), `settingsFieldsPresent`
  (`0x80052E78`), `applyDefaultSettings` (`0x80052554`) and `applyRecordToGlobal` (`0x800474B8`, over
  the copy step 3 already made). `state.live` is gone - nothing on the machine reads a RAM record.
* `applyDefaultSettings` is a step at `0x80002228`, and `bootSequence` now honours a step's skips: a
  call the previous step skipped is not executed and is reported with `ran: false`.
* The Timekeeper's starting image decides the record, and a caller can now supply one:
  `createBusStub({ nvram })` / `new Timekeeper(image)`. The factory image stays the default (a
  cabinet in that state fails the gate at `0x800A7194`); `verify-console.mjs` boots the cabinet image
  `port/fixtures/thrilldgkk-m48t58.bin`, a frozen copy of that file (MAME rewrites the live one on
  every run), whose sha256 the tool checks before using it. It is the cabinet probe 78 measured.
* `createSettingsState`'s slot record starts `0xFF`, the value `0x80052F10` skips; probe 79's
  unchanged NVRAM record is the evidence that the merge has nothing to write.

`tools/verify-console.mjs`, exit 0:

    boot record (NVRAM 0x20) 0300000001010F0002010100000000801400010100000F0F020286A0...
    saved record             0300000001010F0002010100000000801400010100000F0F020286A0...
    SAVED RECORD MATCH
    0x80002228 -> 0x80052554: skipped (probe 79: the cabinet record has no 0xFF field ...)
    0x80052554 on an unset record: writes 01000001010100 at record 0x20..0x26
      (7 fields, menu count 8), 6/7 equal to the saved record -> rec[0x25]=01 saved=04

The writer check runs `applyDefaultSettings` on a scratch copy of the cabinet image whose record
0x20-0x26 is cleared to `0xFF` - the only state that reaches the routine - and compares what it
writes with the cabinet's own bytes. Six of the seven match; `rec[0x25]` is the exception: the screen
opens that field at `0x01` and the cabinet's saved value is `0x04` (a 0..5 setting in
`SETTINGS_FIELDS`), so it was changed after the
defaults were applied (by the operator in this screen, or by whatever writes that byte later). The
rest of the record is never written here, which is why the comparison stops at those seven bytes.

## 32. The analog limits block (0x80042E94), the eighth init step

### 32.1 What the call at 0x80002258 reaches

`8000225c` is the 2D init, so `0x80002258` is the call that precedes it: `bl 0x80042E94`. The routine
starts with `bl 0x80043C2C`, the ADC's *configuration* bit-bang (corrected in §33.2 - it is not an
EEPROM routine), and then works entirely on two
blocks the port already has: `[r2+0x0218]` (the one `SETTINGS_WORDS`/`0x800474B8` fills at
`+0x80..+0x88`) and `[r2+0x04]` (the global block).

   80042ea4  lwz  r5,0x0004(r2)     ; global
   80042eac  lbz  r0,0x0011(r5)     ; global+0x11 picks 0x800432BC (0) or 0x80043388 (non-zero)
   80042eb0  lwz  r3,0x0218(r2)     ; the input block
   80042ec0  addic r4,r3,-1
   80042ec4  stbu r0,1(r4) x4 / bdnz 0x80042EC4     ; eight passes: block 0x00-0x1F = 0
   80042edc  addic r4,r3,0x7E       ; limits at block+0x80, +0x82, ... (lha 2(r4), then lhau)
   80042ee8  addic r9,r3,0x2A       ; pairs at block+0x32, +0x3A, ... (sthu ...,8(r9))

Per axis i, with `v = lha(block + 0x80 + 2i)`:

   80042efc  lha  r6,2(r4)   ; i = 0 only
   80042f00  negate          ; r6 = -abs(v)
   80042f10  sthu r6,8(r9)   ; block[0x32+8i] = that
   80042f14  lhau r6,2(r4)   ; r6 = v
   80042f18  sth  r0,4(r9)   ; block[0x36+8i] = 0
   80042f1c  absolute        ; r6 = abs(v)
   80042f28  sth  r6,2(r9)   ; block[0x34+8i] = abs(v)

The `cmpi r7,0` that decides whether the first store is `-abs` or `0` sits at `80042eec`, inside the
loop, and only the first pass sees `r7 = 0`, so the ROM gives axis 0 the pair `(-1700, +1700)` and
axes 1-4 `(0, +1100)` on the cabinet's record - not five symmetric pairs.

The same five halfwords then produce the sign bytes and the slope:

   80042f30  lha r0,0x80(r3) / 80042f38 rlwinm r0,r0,1,31,31 / stb r0,0x54(r5)
   80042f40  lha r0,0x82(r3) -> 0x55      80042f34  lha r6,0x84(r3) -> 0x56
   80042f5c  lha r0,0x86(r3) -> 0x57      80042f60  lha r6,0x88(r3) -> 0x58
   80042f44  lha r7,0x32(r3) / 80042f4c lha r4,0x34(r3)
   80042f74  subc r4,r4,r7                 ; divisor = lha(0x34) - lha(0x32)
   80042f78  rlwinm r6,r7,16,0,15          ; numerator = (0x32 halfword) << 16
   80042f7c  divw r4,r6,r4                 ; signed, truncating
   80042f80  sth  r4,0x36(r3)              ; -1700 * 65536 / 3400 = -32768 = 0x8000
   80042f84  beq cr1,0x80042F90 / bl 0x80043388 / bl 0x800432BC

`rlwinm r0,r0,1,31,31` keeps the LSB of a one-bit rotation, i.e. bit 31 of the halfword: `global+0x54..
+0x58` hold the *signs*, not magnitudes. The slope is `divw`, and `divw` by zero traps on the 603e, so
the port reports a null slope instead of inventing one.

### 32.2 The branch the cabinet takes: 0x800432BC

   800432d0  addic r3,r31,0x20 / bl 0x80043B24   ; five ADC reads -> block 0x20-0x28
   800432dc  lhz  r7,0x20(r31)                   ; 0x20, 0x22, 0x24, 0x26, 0x28 in order
   800432e0  lbz  r4,0x54(r3) .. 0x58(r3)        ; the sign bytes written a few instructions earlier
   8004330c  subfic r7,r7,0x0FFF                 ; sign != 0 -> 0x0FFF - raw
   80043328  sth  r7,0x30(r31)                   ; then 0x38, 0x40, 0x48, 0x50
   80043340  stb  r6,0x0E(r3)                    ; global+0x0E = 0
   80043348  stb  r4,0x0F(r3)                    ; global+0x0F = 5

`0x80043B24` calls `0x80043E58` six times - `0x80` (thrown away), `0xC0`, `0x90`, `0xD0`, `0xA0`,
`0x80` - and stores the five returns at block `+0x20..+0x28`, zeroing any whose bit 12 is set.
`0x80043E58` is the only reader of an analog channel here, and §33 is the device it talks to.

### 32.3 Probe 80: what the boot produces

`probe80.lua` reads `[r2+4]` and `[r2+0x218]` (`hex(g+0x0E,6)`, `hex(g+0x54,5)`,
`hex(b+0x20,0x10)`, `hex(b+0x30,0x30)`, `hex(b+0x80,0x0A)`) at frames 205-520:

    f=205..480  g0E=000000000100 g54=0000000000
                block20=0000... block30=0000... block80=00000000000000000000
    f=485..520  g0E=000500000100 g54=0000000000
                block20=03FF0000000000000000000000000000
                block30=03FFF95C06A4800000000000044C000000000000044C000000000000044C0000000000
                        00044C00000000000000000000
                block80=06A4044C044C044C044C

so the call fills between frame 480 and 485, `global+0x11 = 0` (the `0x800432BC` tail) and
`global+0x0E/+0x0F` change from `00 00` to `00 05` in the same step. `block+0x80..0x88` reads
`1700, 1100, 1100, 1100, 1100` - the record's `0x28..0x30` halfwords through `SETTINGS_WORDS` - which
is what the pairs and the slope are derived from.

### 32.4 What the port does now

* `analog-setup.js` `configureAnalog(bus, state)` is `0x80042E94`: the 32-byte zero fill, the five
  pairs (`-1700, +1700, 0` then four `0, +1100, 0`), the five sign bytes, `divw`'s slope, then
  `global+0x11` selects `0x800432BC` - `readAnalogBank` (§33) for the six ADC transfers, the `0x0FFF`
  table and `global+0x0E = 0`, `+0x0F = 5`.
* The step is at `0x80002258`, before `0x8000225C`, so `bootSequence` now runs 9 of the 17 init calls
  and reports 7 unported (`init-9-of-17`).
* `createSettingsImage`'s `players` block grew from 0x88 to 0x8A bytes: `SETTINGS_WORDS` writes the
  last halfword at `+0x88` and this routine reads it back with `lha`, so at 0x88 the old allocation
  dropped `record[0x30]` on the floor. 0x8A is the highest byte any ported routine touches; the
  block's real extent on the machine is not measured.

`tools/verify-console.mjs`, exit 0:

    analog block (0x80002258 -> 0x80042E94): step ran, limits 1700, 1100, 1100, 1100, 1100,
      signs 00000, slope -32768, global+0x11 0 -> branch 0x800432bc
      adc reads 0xc0->0x3ff 0x90->0x0 0xd0->0x0 0xa0->0x0 0x80->0x0
        (one call behind: the CS at the end of each transfer starts the conversion)
      0x20-0x5F port    03FF000000000000000000000000000003FFF95C06A48000000...
      0x20-0x5F machine 03FF000000000000000000000000000003FFF95C06A48000000...
      0 of 64 bytes differ
    ANALOG MATCH

The whole 64-byte window now matches with nothing excepted: the earlier version of this section
compared only `0x30-0x5F` and had to name `+0x30` as the unported ADC's byte, which §33 removed. The
check gates on the window, on `global+0x0E = 0`, `global+0x0F = 5` and on
`global+0x54..0x58 = 00 00 00 00 00`.

## 33. The ADC12138 behind the analog reads (0x80043B24 / 0x80043E58)

### 33.1 The device, from the driver and from MAME

`hornet.cpp` names the part in its board notes - "ADC12138 - National Semiconductor ADC12138 A/D
Converter, 12-bit + Serial I/O With MUX (SOP28)" - and creates it in `hornet()`:

    ADC12138(config, m_adc12138);
    m_adc12138->set_ipt_convert_callback(FUNC(hornet_state::adc12138_input_callback));

`thrilldgkk` is `GAME(1998, thrilldgkk, thrilld, hornet_lan, thrilld_gp, ...)`, and `hornet_lan()`
calls `hornet()` plus the LAN board - there is **no** `X76F041` in this configuration. That decides
the two sysreg cases the analog read uses:

    sysreg_r case 3:  r = 0x70; r |= jvs_host->sense() << 7;
                      if (m_x76f041) r |= x76f041->read_sda() << 3;
                      r |= m_adc12138->do_r() | (m_adc12138->eoc_r() << 2);
    sysreg_w case 4:  if (m_x76f041) { write_rst(bit2); write_sda(bit1); write_scl(bit0); }
                      else { cs_w(bit3); conv_w(bit2); di_w(bit1); sclk_w(bit0); }

so bit 3 of the status byte is always 0 here, and case 4 really drives the ADC. The conversion model
is `adc1213x.cpp` transcribed into `port/src/adc12138.js`: eight SCLK rising edges shift DI into an
8-bit register; CS going high decodes it (`mode = input_shift_reg >> (cycle - 8)`, a low nibble of 0
means "convert channel `(mode >> 4) & 0xF`", anything else is a configuration command); the result is
12 bits sign-extended to 13 and shifted out MSB first, with the driver's `(int)(input * 2047.0)`
arithmetic kept so the numbers agree exactly.

The MUX addresses are not in channel order - MAME's switch is `0x8 -> CH0, 0xC -> CH1, 0x9 -> CH2,
0xD -> CH3, 0xA -> CH4, 0xE -> CH5, 0xB -> CH6, 0xF -> CH7` - and `adc12138_input_callback` indexes
`optional_ioport_array<5> m_analog` (tags `ANALOG1..ANALOG5`), returning 0 for an index the set does
not declare. `thrilld_gp` declares `ANALOG1` (steering wheel, `PORT_BIT(0x7ff, 0x3ff, ...)`, so a
cabinet at rest reads `0x3FF`), `ANALOG2` (gas, `0x000`) and `ANALOG3` (brake, `0x000`); the handbrake
and clutch belong to the `gk`/`ge` variants.

### 33.2 0x80043C2C is the ADC's configuration, not an EEPROM routine

The earlier note in this file ("EEPROM/lamp bit-bang ... `0x7D010006` and `0x7D010008` ... waits on bit
7 of `0x7D000003`") was wrong, and disassembling the routine shows why:

    80043c34  li r5,0x7D010000
    80043c44  lbz r4,0x08(r30)              ; the latch shadow
    80043c48  addic r31,r5,0x2F70           ; -> 0x7D012F70, i.e. 0x7D010004 after -0x2F6C
    80043c4c  ori r4,r4,0x0C                ; shadow |= CS|CONV
    80043c5c  and r4,r4,0xFC                ; and clear DI|SCLK
    80043c68  stb r4,-0x2F6C(r31)           ; 0x7D010004: one byte, not 0x7D010006/8
    80043c6c  bl  0x80043CD8                ; send 8 = the auto-cal command
    80043c78  addic r4,r4,0x2F80            ; -> 0x7D002F80, i.e. 0x7D000003 after -0x2F7D
    80043c8c  lbz r5,-0x2F7D(r4) / mtcrf 0x01
    80043c98  bgt cr7,0x80043CA8            ; GT = bit 2 = EOC, not bit 7
    80043cac  li r3,0x8D / bl 0x80043CD8    ; send 0x8D = data out with sign

`0x80043CD8` is the same serial sender as `0x80043E58` (its prologue and frame are identical, it just
takes the byte to send in r3). The two bytes are exactly MAME's configuration commands: `0x08`
(auto cal) and `0x8D` (data out with sign). Both of them leave the model in the state
`device_reset()` already gives it (`data_out_sign = 1`), so the port names the routine in
`detail.unported` instead of running it - it changes nothing the port then reads.

The bit numbering in both routines is settled by the encoding, not by the mnemonics: `mtcrf 1,rX`
selects CR7 through CRM bit 7, and CR7 takes RS bits 28..31, so **CR7.LT = value bit 3, GT = bit 2,
EQ = bit 1, SO = bit 0**. That makes `bgt` an EOC test (bit 2), `bnso` a DO test (bit 0) in the status
byte, and `bnso` after `rlwinm r0,r0,20,0x0F` a **bit 12** test on a reading - the conversion's sign.

### 33.3 The transfer, and the one-call pipeline

`0x80043E58(channel)` masks the shadow to `0xF0`, writes it (SCLK/DI/CONV/CS all low), then repeats
eight times: sample DO into `r26`'s low bit, then clock one DI bit out (bit 7 first, which is the
start bit, `SCLK` toggling around it). Then it raises CONV, samples five more DO bits into `r31`
(`r31 = r26 << 1` first), and finally raises CS. Eight bits out, 8 + 5 = 13 bits back, which is the
whole conversion - but note *when*: `conv_w` only arms `end_conv`, and the actual `convert()` runs on
the CS **high** at the end of the call. So the bits read during a call belong to the channel the
previous call sent, and `0x80043B24`'s first read of `0x80` - whose result is thrown away - exists to
put the pipeline in step. The five stored values therefore map like this:

    slot 0x20 <- conversion of the warm-up 0x80 -> mux 8 -> CH0 -> ANALOG1 = 0x3FF
    slot 0x22 <- conversion of 0xC0 -> mux C -> CH1 -> ANALOG2 = 0x000
    slot 0x24 <- conversion of 0x90 -> mux 9 -> CH2 -> ANALOG3 = 0x000
    slot 0x26 <- conversion of 0xD0 -> mux D -> CH3 -> ANALOG4 (not declared) = 0
    slot 0x28 <- conversion of 0xA0 -> mux A -> CH4 -> ANALOG5 (not declared) = 0

which is exactly probe 80's `block20 = 03FF 0000 0000 0000 0000`.

### 33.4 Probe 81: the reads really go to the sysreg

The ROM computes both ports with `lis r0,0x7D00` + `addic rX,r0,0x2F70/0x2F80`, the same two-instruction
idiom the port reads as "base + offset" in its other sysreg code (§31). If those accesses landed in
plain low RAM instead, RAM 0..8 would hold the shadow writes and the ADC would never see a clock, so
`probe81.lua` prints both sides plus the status byte:

    [p81] f=205 ram0=00000000 ram3=0000 status=F4 adc_w=00
    [p81] f=485 ram0=00000000 ram3=0000 status=F4 adc_w=00
    [p81] f=600 ram0=00000000 ram3=0000 status=F4 adc_w=00

* RAM 0..8 stay zero through the whole boot, so the writes are not landing there.
* `0x7D000003` reads `0xF4` = `0x70 | bit 7 (JVSINIT sense) | bit 2`, and bit 2 is EOC - a conversion
  has been armed and not yet ended by a CS pulse, which only happens if the game is clocking the part.
  (`0x7D010004` reads 0, as a write-only window should.)

### 33.5 What the port does now

* `adc12138.js`: `Adc12138` - MAME's state machine (`cs_w`/`conv_w`/`di_w`/`sclk_w`/`do_r`/`eoc_r`,
  `convert`, `configure`), the `SINGLE_ENDED` MUX table, `ADC12138_ANALOG` (the `thrilld_gp`
  defaults), `SYSREG_STATUS_STATIC` and `adcStatusByte`.
* `sysreg.js` owns one instance and answers read offset 3 with the status byte and write offset 4 with
  the four serial lines, which is the driver's `sysreg_r`/`sysreg_w` pair minus the x76 branch.
* `analog-inputs.js`: `readAnalogChannel` (`0x80043E58` - the eight-bit send, the five-bit read, the
  shadow writes and the closing CS pulse) and `readAnalogBank` (`0x80043B24` - the warm-up read, the
  five slots, the bit-12 zero rule).
* `analog-setup.js` calls `readAnalogBank` where `0x800432BC` does and reports the readings in
  `detail.adcReads`; the only `unported` entry left in this step is the configuration routine.

`tools/verify-console.mjs`, exit 0:

    adc reads 0xc0->0x3ff 0x90->0x0 0xd0->0x0 0xa0->0x0 0x80->0x0
      (one call behind: the CS at the end of each transfer starts the conversion)
    0x20-0x5F port    03FF000000000000000000000000000003FFF95C06A48000000...
    0x20-0x5F machine 03FF000000000000000000000000000003FFF95C06A48000000...
    0 of 64 bytes differ
    ANALOG MATCH

The window grew from `0x30-0x5F` to `0x20-0x5F` because the five readings are now part of what the
check can hold the port to, and the exception for the ADC pair is gone: there is nothing left in this
step that the port does not produce.
## 34. `0x80002268` -> `0x8000D2DC`: the LAN bring-up and its pool

The eighth init call of the fifteen, and the first one that reaches hardware above the sysreg block:
the GN676 LAN board's two windows. It is two routines back to back - `0x8000D2DC` initialises a
7220-byte RAM pool and then calls `0x8000D138` (the board's handshake) and `0x8000D0E0` (its ten
configuration bytes).

### 34.1 The call and its argument

    80002260  lbz   r0,0x010A(r30)   ; global+0x10A
    80002264  extsb r3,r0
    80002268  bl    0x8000D2DC

`global+0x10A` is written by `0x80047810`, which the port now runs as part of `applyRecordToGlobal`:

    80047810  lbz    r0,0x005C(r1)    ; rec[0x1C]
    80047814  extsb. r4,r0
    80047818  stb    r0,0x010A(r3)    ; global+0x10A = the byte
    8004781c  blt    0x80047828       ; signed < 0 -> 0
    80047820  cmpi   cr1,r4,0x0003
    80047824  ble    cr1,0x80047830   ; <= 3 -> keep
    80047828  li     r0,0
    8004782c  stb    r0,0x010A(r3)

so the mode is a signed clamp to 0..3, and the cabinet's `rec[0x1C] = 0` gives 0.

### 34.2 The pool

`[r2+0x58]` is `0x80251BAC` and `[r2+0x68]` is `0x802537E4` (probe 82 measured both):

    8000d2f0  bl    0x80001528     ; mfspr r3,tblo - the time base's low word
    8000d300  stw   r3,0x0000(r4)  ; [r2+0x54] = the stamp
    8000d2fc  li    r5,0x1C34
    8000d314  stbu  r6,0x0001(r3)  ; 7220 zero bytes
    8000d31c  addic r3,r4,-0x01F4
    8000d328  li    r5,0xFFFFFFFF
    8000d32c  stbu  r5,0x01F4(r3)  ; x4
    8000d338  sth   r3(0x1F0),0x0008(r30)
    8000d340  stb   r4(4),0x0002(r30)
    8000d344  sth   r31,0x0006(r30)   ; the argument
    8000d348  stb   r6(0),0x0001(r30)
    8000d34c  stw   r3(0x1FC),0x0010(r30)

`stbu` is *store byte with update*, not a word store, so the four slots get one `0xFF` each. Probe 85
confirms it: at frame 558 the four 4-byte windows read `FF 00 00 00`, which a word store would have
made `FF FF FF FF`.

### 34.3 `0x8000D138`: the handshake

    8000d158  lbz r5,0x0008(r4) / andi. r5,r5,0x00BF / stb -> 0x7D010004   ; COMRES low
    8000d168  lbz r5,0x0008(r4) / ori  r5,r5,0x0040 / stb 0x0008(r4)      ; the shadow |= 0x40
    8000d180  stb r4,-0x2F6C(r31) -> 0x7D010004                          ; COMRES high
    8000d184  bl 0x80001200                     ; mtdcr DCR 3, r3 = 0xD03C058F
    8000d190  lbz r4,-0x2F00(r28)               ; r28 = 0x7D042F40 -> 0x7D040040
    8000d194  rlwinm r4,r4,28,28,31 / mtcrf 0x01,r4
    8000d1a0  beq  cr7,0x8000D1CC               ; bit 5 set -> straight past the wait loop
    8000d1d4  bl   0x8000C4E0                   ; the receive queue, [r2+0x6C] and [r2+0x70]
    8000d1ec  bgt  cr7,0x8000D218               ; second poll: bit 6
    8000d218  bl   0x8000C30C / udelay(0x2710) / bl 0x8000C30C
    8000d228  stb  r29,-0x2F20(r28)             ; 0x7D040020 = 0
    8000d230  50 x (udelay(0x2710) + 0x8000C30C)
    8000d24c  stb  r4(0x80),-0x2F20(r28)        ; 0x7D040020 = 0x80
    8000d25c  stb  r29,-0x2F2C(r30)             ; 0x7D050004 = 0
    8000d260  stb  r4(0xFF),-0x2F70(r31)        ; 0x7D010000 = the LED byte again
    8000d26c  bl   0x80001200                   ; mtdcr DCR 3, r3 = 0xD0384372
    8000d270  stb  r29,-0x2F2C(r30)             ; 0x7D050004 = 0 again
    8000d278  b    0x8000D2B8                   ; return 0

The two polls are the same CR7 construction §32 settled: `rlwinm r4,r4,28,28,31` rotates the byte so
its high nibble lands in the low nibble, and `mtcrf 1,rX` maps that nibble to CR7 as LT=bit 7,
GT=bit 6, EQ=bit 5, SO=bit 4. So `beq` at `0x8000D1A0` is a test of **bit 5** and `bgt` at
`0x8000D1EC` a test of **bit 6**. A timeout returns 1 from `0x8000D29C` (first poll) or 3 from
`0x8000D27C` (second), both after a print through `0x800000D8`; and the two 1000-pass waits are
`udelay(1000)` each, so a dead board costs two seconds before the routine gives up.

`0x80001200` is one instruction - `mtdcr` DCR 3 - and `0x80001528` is `mfspr r3,tblo`; neither has a
port counterpart yet (§34.6).

### 34.4 `0x8000D0E0`: the ten LANC2 bytes

`0x8000D354` reloads the pool's argument (`lha r3,0x0006(r30)`) and passes it in r3. The routine
reads the pool's own `+0x10` halfword and splits it:

    8000d0e8  lwz r0,0x0010(r5)         ; 0x1FC
    8000d0f4  stb r5(0x20),-0x2F25(r4)  ; 0x7D05000B = 0x20
    8000d0f8  stb r3,-0x2F2B(r4)        ; 0x7D050005 = the argument
    8000d0fc  srawi r3,r0,8             ; 0x01
    8000d100  stb r3,-0x2F14(r4)        ; 0x7D05001C = 0x01
    8000d108  stb r0,-0x2F13(r4)        ; 0x7D05001D = 0xFC
    8000d10c  stb x4 r3(0),-0x2F24..21  ; 0x7D05000C..0x0F = 0
    8000d120  stb r3(1),-0x2F2C(r4)     ; 0x7D050004 = 1

### 34.5 What the machine leaves (probes 85, 86)

`probe85.lua` samples the pool, the four slots, `0x7D010000`, `0x7D040040` and the 26 bytes at
`0x7D050004` every second frame from 500 to 720, and prints only on change; `probe86.lua` adds
`0x7D040020`:

    [p85] f=556 l1_40=40 l2=0000555500060000000000...
    [p85] f=558 sum=0285 hdr=0000040000000000...00 256E  mark=FF000000|FF000000|FF000000|FF000000
                   l1_40=60 l2=0000000000000000000000000000...
    [p85] f=694 hdr=00010434... l2=0100555500060020 0800...01FC l1_40=40
    [p86] f=520 l1_20=FF l1_40=00   [p86] f=558 l1_20=FF l1_40=60

* The pool's init and the pulse land at frame 557-558; `0x7D040040` is `0x40` before and `0x60`
  after, so bit 5 is what the reset raises and both polls pass on the first read - the machine
  spends its 520 ms of `udelay` without a single retry.
* The running sum over the whole 7220 bytes is `0x0285` at frame 558. The header's own bytes are
  `0x04 + 0x01 + 0xF0 + 0x01 + 0xFC = 0x1F2` and the two bytes at `+0x1E` are `0x25`/`0x6E`
  (`0x93`), which adds to exactly `0x0285`: everything from `+0x20` to `+0x1C33` is zero. `+0x1E` is
  not this routine's - it changes every frame from 558 on.
* `0x7D040020` reads `0xFF` at every frame, before and after the two stores, so LANC1's read side is
  a status block and `+0x40` is its only stateful offset.
* By frame 694 the header has moved on (`+0x01 = 01`, `+0x03 = 05`, a counter at `+0x03` and
  `+0x14`), so the comparison is against frame 558, and LANC2 reads `01 00 55 55 00 06 00 20 08 00
  ... 01 FC`: the ten stores survive except `+0x0C..0x0F`, which the main loop reuses.

### 34.6 What the port does now

* `lan-board.js`: the two windows, the measured status byte (`+0x40` = `0x40`, `0x20` after a COMRES
  rising edge), LANC2 as a register file, and LANC1's other offsets answering `0xFF`.
* `sysreg.js` owns the board and forwards bit 6 of write offset 4 to `setComres`, next to the ADC's
  four serial lines in bits 3..0 - one register, two devices.
* `lan-init.js`: `initialiseLan` (`0x8000D2DC` - the pool, its header, the slot flags, the pulse,
  both polls, the 520 ms of waits, the two `0x8000D020` stores, the LED) and `configureLan2`
  (`0x8000D0E0`). `createLanState` is the pool and the slot table, carried in `createSettingsState`.
* `global-settings.js` runs `0x80047810`, so the argument is the record's clamped game mode rather
  than a stand-in.
* Named in `detail.unported` instead of implied: `0x80001528` (the time base, so `state.lan.time`
  stays null), `0x80001200` (`mtdcr` DCR 3 - there is no DCR file in the port, §15), `0x8000C30C`
  (the service call the handshake makes 52 times), `0x8000C4E0` (the receive queue's two-argument
  init) and `0x800000D8` (the timeout print; this cabinet times neither poll out).

`tools/verify-console.mjs`, exit 0:

    LAN bring-up (0x80002268 -> 0x8000D2DC): step ran, pool 7220 bytes, argument 0, polls 1/1,
      0x7D040040 = 0x60 (probe 85: 0x60 from frame 558)
      COMRES 0x7D010004 0x0C -> 0x4C (shadow 0x0C), LANC1+0x20 written 2x, LED 0x7D010000 = 0xFF
      0x00-0x1D port    000004000000000001F0000000000000000001FC00000000000000000000
      0x00-0x1D machine (identical)   (probe 85, frame 558)
      pool body 0x1E-0x1C33 zero, slot flags ff ff ff ff
      LANC2 +04/+05/+0B/+1C/+1D 01 00 20 01 fc  (probe 85/86, frame 694)
    LAN MATCH

The shadow byte is worth a note: `global+0x08` is not zero when this call runs, because the analog
step left the ADC's lines in it, so the two stores are `0x0C` and `0x4C` rather than `0x00`/`0x40`.
The port asserts the invariant (low = shadow & ~0x40, high = shadow | 0x40), not the constant.
## 35. `0x8000226C` -> `0x800A6AF4`: the display timing choice

The ninth init call is five instructions, and on the measured cabinet it does nothing at all. It is
worth its own section because the reason it does nothing is a mode byte the port does not model yet,
and because the routine it *would* reach is a hardware setup for a different monitor.

### 35.1 The routine

    800a6af4  lwz   r4,0x0004(r2)   ; the global block
    800a6af8  li    r3,0x00004B00
    800a6afc  lbz   r0,0x0051(r4)   ; the mode byte
    800a6b00  cmpli r0,0x0001       ; CR0
    800a6b04  cmpli cr1,r0,0x0002
    800a6b08  beq   0x800A6B10      ; r0 == 1 -> tail call
    800a6b0c  bnelr cr1             ; r0 != 2 -> return 0x4B00
    800a6b10  b     0x8004C414      ; r0 == 2 -> tail call, its r3 is the caller's result

so modes 1 and 2 reach `0x8004C414` with `r3 = 0x4B00`, and every other value returns `0x4B00`
without touching anything. The caller ignores r3, and its next two instructions (`0x80002270`: load
`global+0x0E`, store `global+0x2C = 1` only when it is non-zero) fall through because the analog step
at `0x80002258` leaves `global+0x0E` at 0.

### 35.2 What the machine does (probe 87)

`probe87.lua` reads the global block's pointer and `+0x50`, `+0x51`, `+0x59..+0x5F` every 20 frames:

    [p87] f=200 global=00000000 +50=3C +51=60
    [p87] f=220 global=80250004 +50=00 +51=00
    [p87] f=440 global=80250004 +50=03 +51=04
    [p87] f=700 global=80250004 +50=03 +51=04

The byte is `0x04` from frame 440 on - not 1, not 2 - so the branch is not taken and the routine's
entire effect is the return value. It is written by one of two routines the port does not run:

    800531f4-800532dc   an 8-entry table at [r2+0x62C], 0x10 bytes each: a 7-byte signature match
                        stores global+0x52 = index, global+0x51 = entry[4], global+0x50 = entry[5]
    8005c3f0-8005c400   global+0x50..+0x52 from a record at r6+0x28..+0x2A (the JVS/cabinet read)

Nothing in the boot path the port ran when this was written wrote them, which is why
`state.global+0x51` was 0 rather than 4. **§37 closes this**: 0x800531F4 is the writer,
the port now runs it, and the byte is 0x04 like the machine's - the display timing check now
requires equality instead of settling for "not 1 or 2".

### 35.3 `0x8004C414`, the branch this cabinet never takes

    8004c414  li r0,0x70000 / addic r0,r0,0x800     ; 0x70800 = 460800
    8004c41c  divwu r0,r0,r3                        ; / 0x4B00 = 1
    8004c420  addic r3,r0,-0x0001                   ; quotient - 1
    8004c428  addic r5,r0(0x40000000),-0x0040       ; r5 = 0x3FFFFFC0
    8004c430  stb (r3 >> 8),0x0044(r5) / stb r3,0x0045(r5)
    8004c43c  stb 0x08,0x0046(r5) / stb 0x00,0x0047(r5)
    8004c44c  stb 0x80,0x0048(r5) / stb 0xC0,0x0042(r5)
    8004c45c  lbz r0,0x0049(r5) / ori 0x0078 / stb 0x0040(r5)
    8004c478  lbz r0,0x0007(global) / ori 0x0018 / stb 0x0007(global)
    8004c488  stb r0,0x7D010007                     ; the CG control register

Six timing bytes go to `0x3FFFFFC0+0x40..0x48` and the CG control byte gets bits 3 and 4 set. That
window is the CPU's internal register space, which the port leaves unmapped for the same reason it
leaves the 403GA's serial port unmapped (§15), and no measured cabinet enters it - so §35.4 names the
routine instead of inventing a window for it.

### 35.4 What the port does now

* `display-timing.js`: `selectDisplayTiming` (the five instructions over `state.global`, returning the
  selector, the two modes, the argument and whether the tail call happens) and the constants the
  addresses name.
* `boot.js`: the step at `0x8000226C`, and that call site leaves `BOOT_INIT_CALLS`.
* `detail.unported` names `0x8004C414` and both writers of `global+0x50..+0x52`.

`tools/verify-console.mjs`, exit 0:

    display timing (0x8000226C -> 0x800A6AF4): step ran, global+0x51 port 0 / machine 4
      (probe 87, frames 440-700), r3 19200 -> returned, 0x8004C414 not reached
      global+0x0E 00: the caller's 0x80002270 test stores global+0x2C only when it is non-zero,
      so nothing follows this call
    DISPLAY TIMING MATCH
## 36. `0x80002284` -> `0x800891C4`: two global-block fields cleared

The tenth init call is the smallest one yet, and the first with no device behind it at all.

### 36.1 The routine

    800891c4  lwz r3,0x0004(r2)   ; the global block - r3 is left holding its address
    800891c8  li  r0,0
    800891cc  stw r0,0x003C(r3)   ; global+0x3C, a word
    800891d0  stb r0,0x0018(r3)   ; global+0x18, a byte
    800891d4  blr

No call, no branch, no bus access. r3 is left pointing at the global block, which is a register
side-effect rather than a result: `0x80002288` calls `0x800282D0` next and overwrites r3, so the port
reports no value.

### 36.2 What the two fields belong to

They are the frame dispatcher's state, which is why the boot bothers to start them clean:

    800891e8  lwz r3,0x002C(global) / cmpi 0 / cmpi cr1 1 / cmpi cr6 3
    8008922c  +0x2C == 0 -> 0x80093334, then global+0x2C = 1, then 0x8008907C
    80089254  +0x2C == 1 -> 0x800893FC, and global+0x2C = 0 when it returns non-zero
    80089270  +0x2C == 3 -> 0x8005073C
    800892a0  the same dispatch without the frame prologue - and it clears global+0x3C itself

so the pair is cleared here and at `0x800892A0` before the dispatcher reads +0x2C. The boot leaves
+0x2C at 0 (the step at `0x8000226C` measured it), which is the "not yet running" arm.

### 36.3 What the machine shows (probe 88)

`probe88.lua` reads `global+0x18`, `+0x3C`, `+0x2C` and `+0x13` every second frame from 480 to 700:

    [p88] f=480 g+18=00 g+3C=00000000 g+2C=00000000 g+13=00
    [p88] f=590 g+18=00 g+3C=00000000 g+2C=00000000 g+13=00
    [p88] f=592 g+18=01 g+3C=00000000 g+2C=00000000 g+13=00
    [p88] f=700 g+18=01 g+3C=00000000 g+2C=00000000 g+13=00

The whole 480-700 range has exactly two distinct states, and the only change is `+0x18` going to 1 at
frame 592 - after the init calls finish (~557), so it is the main loop's value, not this routine's.
`+0x3C` never leaves zero. Both fields are therefore already zero when the routine runs, and the
machine's bytes cannot distinguish "the routine cleared them" from "they were zero"; that is why the
check seeds them instead of comparing them.

### 36.4 What the port does now

* `frame-state.js`: `clearFrameState` (the two stores over `state.global`, returning each field's
  before/after and whether anything changed) plus the two offsets.
* `boot.js`: the step at `0x80002284`; `0x80002284` leaves `BOOT_INIT_CALLS`.
* `detail.unported` names the frame dispatcher (`0x800891E8` / `0x800892A0`) and its three arms
  (`0x80093334`, `0x800893FC`, `0x8005073C`), none of which is ported.

`tools/verify-console.mjs`, exit 0:

    frame state (0x80002284 -> 0x800891C4): step ran, boot global+0x3C 0x00000000 / +0x18 00;
      seeded 0x12345678 / AB -> 0x00000000 / 00
      probe 88: +0x3C is 0x00000000 at frames 480-700 and +0x18 is 0x00 until frame 590, 0x01 from 592
    FRAME STATE MATCH

The seeded half is the real test of the routine's body: a state whose two fields are non-zero comes
out zeroed, which is what the four instructions do and what the machine's already-zero bytes cannot
show.
## 37. `0x800531F4`: the cabinet table, and where `global+0x51` comes from

§35 left one loose end: the display timing step dispatches on `global+0x51`, and the machine's byte is
`0x04` while the port's was `0`. This is the routine that writes it, and the chain that feeds it.

### 37.1 The three calls

    800465f0  li r4,0x7D020000 / addic r4,-1 / li r0,0x10 / bdnz loop
              lbzu r0,0x0001(r4) / stbu r0,0x0001(r3)        ; 16 bytes of NVRAM -> the buffer
    80046624  the same loop with the halves swapped            ; the buffer -> NVRAM (the write path)
    800466f4  li r0,7 / loop: sum += halfword / subfic r0,r6,-1 / cmpl r0,r3
                                                               ; the ID's checksum
    800531f4  the lookup (below)

The signature is NVRAM `0x7D020000..0x0F`, not a ROM constant: `0x800465F0` copies exactly 16 bytes
out of the Timekeeper. On this cabinet those are

    47 4B 37 31 33 00 00 00 19 98 4B 2A 41 00 A8 C1
    G  K  7  1  3  .  .  .  0x19 0x98 K  *  A  .  0xA8C1

("GK713", three zero bytes, `0x19`, `0x98`, "K*", "A", a zero and the checksum word). The seven
halfwords `0x00..0x0C` sum to `0x573E`, and `0x800466F4` requires the halfword at `+0x0E` to be its
complement: `0xA8C1`. It is, in the fixture the port boots (`port/fixtures/thrilldgkk-m48t58.bin`),
so the gate at `0x800A6FE8` passes on this image - and `0x800A7020` is where a cabinet with a bad
checksum hangs forever (`b 0x800A7020`, an unconditional branch to itself after the message).

### 37.2 The lookup

    800531f4  lwz r7,0x062C(r2)        ; the table: 8 slots of 0x10 bytes, at 0x80180340
    800531f8  li r4,8 / lwz r5,4(r2)   ; 8 slots, the global block
    80053204  stb r6(0),0x0052(r5)     ; global+0x52 = 0
    80053208  stb r6(0),0x0051(r5)     ; global+0x51 = 0
    8005320c  stb r6(0),0x0050(r5)     ; global+0x50 = 0
    8005321c  addic r10,r7,-0x10
    80053220  lwzu r11,0x10(r10)       ; r11 = slot's pointer, r10 = table + 0x10*i
    80053224  lbz r4,0(r11) / extsb / cmpl r9,r4        ; entry[0] vs sig[0]
    80053234  lbz r0,1(r11) / lbz r4,1(r3) / cmpl       ; entry[1] vs sig[1]
    80053248  ... entry[2] vs sig[2], entry[3] vs sig[3], entry[4] vs sig[4]
    80053284  lbz r4,5(r11) / lbz r0,0x000A(r3)         ; entry[5] vs sig[0x0A]
    80053298  lbz r4,6(r11) / lbz r0,0x000B(r3)         ; entry[6] vs sig[0x0B]
    800532ac  addic r8,r8,1 / bdnz 0x80053220           ; next slot, 8 times
    800532b4  cmpli r8,8 / rlwinm r4,r8,4 / addc r4,r7,r4 / bne 0x800532CC
    800532c4  li r3,1 / blr                             ; no slot matched -> return 1
    800532cc  lbz r0,5(r4) / lbz r4,4(r4)               ; the slot's own +4 and +5
    800532d4  stb r8,0x0052(r5)                         ; global+0x52 = slot index
    800532d8  stb r4,0x0051(r5)                         ; global+0x51 = slot[4]
    800532dc  stb r0,0x0050(r5)                         ; global+0x50 = slot[5]

Two details the encodings settle rather than the mnemonics: the compared bytes are `entry[0..4]`
against `sig[0..4]` but `entry[5]` and `entry[6]` against `sig[0x0A]` and `sig[0x0B]` - so the
seven-byte pattern skips the signature's middle bytes - and the two values written to
`global+0x51`/`+0x50` come from the *slot* (`table + index*0x10 + 4/+5`), not from the string the
slot points at.

The found path then validates further before copying:

    800532e0  sig[5] == 0 or sig[6] == 0 or sig[7] == 0  (else return 1)
    8005330c  sig[8] == 0x19 or sig[9] == 0x98           (else return 1)
    80053324-80053348  stb sig[0..4],0x0044..0x0048(r5), with 0x80053344 stb 0,0x0049(r5)
    8005334c-80053358  lbz sig[8] / lbz sig[9] / rlwimi / sth,0x004A(r5)
    80053360  stb sig[0x0A],0x004C(r5) / 80053370 stb sig[0x0B],0x004D(r5)
    8005336c  stb 0,0x004F(r5) / 80053374 stb 0x42,0x004E(r5)
    80053368  li r3,0 / blr

### 37.3 The table, measured (probe 89, frame 440)

    [p89] f=440 table=80180340 g50=03 g51=04 g52=07 g53=00
    [p89] slot0 ptr=800AAE70 extra=00000101 entry=474E3731334A4100   "GN713JA"
    [p89] slot1 ptr=800AAE78 extra=00000101 entry=474D3731334A4100   "GM713JA"
    [p89] slot2 ptr=800AAE80 extra=00000100 entry=47503731334A4100   "GP713JA"
    [p89] slot3 ptr=800AAE88 extra=00000101 entry=47453731334A4100   "GE713JA"
    [p89] slot4 ptr=800AAE90 extra=0101FF00 entry=4745373133554600   "GE713UF"
    [p89] slot5 ptr=800AAE98 extra=020201FF entry=474B373133454100   "GK713EA"
    [p89] slot6 ptr=800AAEA0 extra=020201FF entry=474B373133454500   "GK713EE"
    [p89] slot7 ptr=800AAEA8 extra=04030100 entry=474B3731334B2A00   "GK713K*"

`extra` is the slot's `+4..+7`; `+4` is the byte that becomes `global+0x51` and `+5` the one that
becomes `global+0x50`. Slot 7 is this ROM set's entry, and its `04`/`03` are the machine's
`global+0x51`/`+0x50`, with `global+0x52 = 07` naming the slot.

So the monitor byte is the cabinet type: `0` on the four sets that need no display timing change,
`1` on "GE713UF", `2` on "GK713EA"/"GK713EE", and `4` on "GK713K*". `0x800A6AF4` only reaches
`0x8004C414` for 1 and 2 - which is why this set stays out of it, and why the port's earlier
"selector 0 vs 4" was the only thing wrong with that step.

### 37.4 The ID block (probe 90)

    [p90] f=440 +44..4F=474B3731330019984B2A4200
    [p90] f=700 +44..4F=474B3731330019984B2A4200

"GK713", `00`, `0x19`, `0x98`, "K*", `0x42`, `00` - exactly the stores at `0x80053324-0x80053374`,
unchanged from frame 440 to 700.

### 37.5 What the port does now

* `game-id.js`: `readGameId` (`0x800465F0`, from the modelled Timekeeper), `verifyGameId`
  (`0x800466F4`), `matchCabinetTable` (`0x800531F4`, with the eight slots transcribed from probe 89 and
  every slot's ROM address) and `checkGameId`, which runs the three in the machine's order.
* `boot.js`: `BOOT_GAME_ID` and the stage - run after the wait and the LED stores, before the init
  calls, which is where the machine has it (frame 440 is before the init calls' ~557).
* `boot.gameId` reports the signature, the checksum, the matched slot, the three global bytes and the
  copied block.

`tools/verify-console.mjs`, exit 0:

    cabinet ID (0x800A6FE8: 0x800465F0 -> 0x800466F4 -> 0x800531F4): signature
      474B37313300000019984B2A4100A8C1, checksum 0x573E / stored 0xA8C1 valid, slot 7 "GK713K*"
      -> global+0x51 4 +0x50 3 +0x52 7
      NVRAM 0x00-0x0F  474B37313300000019984B2A4100A8C1  (probe 89: the fixture's own bytes)
      global+0x44-0x4F 474B3731330019984B2A4200  (probe 90, frames 440 and 700)
    GAME ID MATCH
    display timing (0x8000226C -> 0x800A6AF4): step ran, global+0x51 port 4 / machine 4
      (probe 87, frames 440-700), r3 19200 -> returned, 0x8004C414 not reached
    DISPLAY TIMING MATCH

The display timing check now requires the selector to *equal* the machine's `0x04`; it used to settle
for "not 1 or 2", which was all the port could honestly claim while the writer was missing.

`0x800A6E78`, the other caller, writes a 16-byte ID into NVRAM (`0x80046624`) before matching -
that is the first-boot/service path, and §38 ports it. Still unported from this area: the
console/JVS traffic `0x800A6FE8` prints around the check.
## 38. `0x80046624` and `0x800A6E78`: how a cabinet's ID gets set

§37 ended with the ID already in NVRAM and matched back to slot 7. This is the routine
that puts it there, and the guard that decides when it runs.

### The write (`0x80046624`)

Sixteen bytes, a plain copy:

```
80046624  addic r4,r3,-1                        ; r4 = the caller's buffer - 1
80046628  li r3,0x7D020000 / 80046630 addic r3,r3,-1   ; r3 = NVRAM - 1
8004662c  li r0,0x10 / 80046634 mtspr ctr,r0
80046638  lbzu r0,0x0001(r4) / 8004663c stbu r0,0x0001(r3)
80046640  bdnz 0x80046638                       ; sixteen bytes, then blr
```

Nothing here recomputes the checksum. The two bytes at `+0x0E` are copied along with the rest, so
`verifyGameId`'s gate judges whatever the caller supplied: a bad ID is **not** repaired here, it
fails at `0x800466F4` and hangs at `0x800A7020`. That is the machine's behaviour, and the port
keeps it (the write refuses any length but 16 and copies the bytes verbatim).

### The caller's tail (`0x800A6E78`)

```
800a6e70  bl 0x80046624        ; write the 16 bytes to NVRAM 0x00
800a6e74  addic r3,r1,0x008E    ; the same buffer again
800a6e78  bl 0x800531F4         ; and match it
```

The buffer is `r1+0x8E`, filled a few instructions earlier by the JVS read `0x800A79A0`. The
request is set up at `0x800A6E10-0x800A6E3C`: `0x71` at `0x8C`, `0x00` at `0x8D`, `0x20` at
`0x8E`, `0x10` at `0x8F`, `r3=1`, `r4=4`, `r5` = that buffer, `r6=0x40`. So the ID a cabinet
installs is **the one its JVS device reports**, not a constant in the game.

### When it runs (`0x800A6CB4`)

Its only caller in the image is `0x800021DC`, and the branch before it decides:

```
800021d0  bl 0x800A7A8C          ; the JVS bring-up
800021d4  cmpi r3,-1
800021d8  bne 0x800021F8          ; came up -> normal boot
800021dc  bl 0x800A6CB4           ; -1 -> install an ID
800021e8  udelay(0x7A120)          ; 500000 us, looped forever from 0x800021EC
```

So this is the **first-boot / service path**, not part of a configured cabinet's boot: it only runs
when the JVS chain did not come up, and it never returns - the routine ends in a hang, waiting for
a power cycle.

The routine itself (`0x800A6CB4-0x800A6E80`):

```
800a6cc4  li r3,0x11 / bl 0x8004C588     ; LED segments
800a6ce8  print the current ID from global+0x44, global+0x4A, [r2+0xCEC], [r2+0xCF0]
800a6d34  r29 = 0x0F4240 / bl 0x8000A9D4  ; a one-second delay
800a6d44  bl 0x80046850                   ; pattern-test the 8 KB NVRAM, 0 on success
800a6d48  cmpi r3,0 / beq 0x800A6D7C       ; failure -> print and loop at 0x800A6D54
800a6d7c  print, then 0x70 at 0x8C         ; a first JVS read (0x800A79A0)
800a6da4  ... 0x8E..0x94 of its reply, printed via 0x80045F3C
800a6e10  0x71 at 0x8C, 16 bytes           ; the ID read
800a6e70  bl 0x80046624                    ; write it
800a6e78  bl 0x800531F4                     ; match it
```

`0x80046850` is a memory-style test: it fills the `0x1FF8` bytes at `0x7D020000` with an
ascending byte pattern and reads it back (`0x80046850-0x80046934`), then a descending one
(`0x80046944-0x8004696C`), returning 0 if both compared equal. So the NVRAM is checked before it
is written - and left holding the test pattern, which is why a cabinet that ran this path needs its
settings re-entered before the next boot can pass the gate at `0x800A6F58`.

### Why the port does not run it at boot

`0x800021D4` branched away on this cabinet: the boot reaches `0x800A6F58` (`0x80002210`), which is
on the `bne` side, and the NVRAM is already valid at frame 440 (§37). So this path never ran
here, and the port keeps it as a routine `boot.js` never calls - `installGameId` - rather than as a
boot step. Running it would have overwritten the measured cabinet's ID with a JVS reply the port does
not model, and would have left the pattern test's bytes behind.

### The measured check

`tools/verify-console.mjs` starts from a **blank** Timekeeper (all 8 KB zero - what the pattern test
or an unset device leaves), proves its gate fails, installs the fixture's own 16 bytes, and requires:

```
install (0x80046624 -> 0x800A6E78): blank -> invalid, after 16 bytes
474B37313300000019984B2A4100A8C1 (valid) = fixture, slot 7 +0x51 4 +0x50 3,
0x10+ untouched yes, corrupt ID -> invalid
ID WRITE MATCH
```

That is the round trip: a device with no ID fails `0x800466F4`, the write reproduces the fixture
image byte for byte, the gate then passes and the lookup finds slot 7 - and flipping one byte of the
installed ID makes the gate fail again, so the check is driven by the bytes and not by the default
image. Bytes `0x10` and above must stay zero: the copy is exactly 16 bytes, and `0x10` is one of the
gate's own checksum words.

The port does **not** use the factory image as the starting point for this check, even though
`new Timekeeper()` starts there: the factory image already carries this cabinet's ID
(`47 4B 37 31 33 00 00 00 19 98 4B 2A 41 00 A8 C1`), so installing into it would prove nothing.

Still unported here: `0x800A79A0` (the JVS read itself - the port takes the bytes as an argument),
`0x80046850`'s exact pattern test (described above, not modelled), `0x800A7A8C`'s internals (the JVS
bring-up that chooses the branch), and the console text at `0x80045F3C` / `0x80054764` /
`0x80054524`.
## 39. `0x80002288` -> `0x800282D0`: the 2D view, written through the global block

The init call after the frame-state clear. Its only caller in the image is `0x80002288` (every
`bl` whose target is this address was scanned), and the routine is `0x800282D0-0x800283F8`.

### What it writes

Six halfwords into the global block, then the same six into the K037122's register file:

```
800282d0  li    r0,0x00010000              ; the bias
800282d4  addic r3,r0,-0x01B0                r3 = 0xFE50 = -0x1B0
800282d8  addic r0,r0,-0x0290                r0 = 0xFD70 = -0x290
800282f0  sth   r0,0x0330(r11)              global+0x330 = 0xFD70
800282f4  lhz   r31,0x0330(r11)              and read back
800282f8  sth   r3,0x0332(r11)              global+0x332 = 0xFE50
80028314  sth   r12(0x1000),0x0336(r11)      global+0x336 = 0x1000
80028320  sth   r12,0x0338(r11)              global+0x338 = 0x1000
80028330  sth   r10(0),0x033A(r11)           global+0x33A = 0
8002836c  sth   r31,0x0000(r4)               the game-heap record at [r2+0x2A4]
80028370  sth   r31,0x4090(r3)               0x74000020 = 0xFD70
8002837c  sth   r0,0x4092(r3)                 0x74000022 = 0xFE50
80028394  sth   r0,0x4096(r3)                 0x74000026 = 0x1000
800283a0  sth   r0,0x4098(r3)                 0x74000028 = 0x1000
800283ac  sth   r0,0x409A(r3)                 0x7400002A = 0
```

Every register value is a **read-back** of the global block: six `lhz` at `0x800282F4-0x8002833C`
and six stores that use their results (`sth r31,0x4090(r3)` after `lhz r31,0x0330(r11)`). The
port reads it back the same way rather than reusing the constant, because a global block that
dropped a write would put the same wrong value in the registers on the machine.

The hardware is the K037122 register file at `0x74000020-0x7400002A`: register 0x20 is the scroll
pair and 0x24/0x28 are the four zoom increments (§8's renderer reads them), so this is the
2D view at unit zoom, X offset -0x290 and Y offset -0x1B0. The boot's own 2D register block
(`0x80002CE4`) programs the same registers with the config's Y, 0x0E50 - the difference is the
whole point of this routine.

### What is not ported

The routine also copies the six halfwords into a 0x2A-byte record at `[r2+0x2A4]`, clears a second
record at `[r2+0x30C]`, writes 1 into `[r2+0x318]`, and stores `[r2+0x2B8]` into `[r2+0x2B0]` and
`[r2+0x2B4]`. Those are the game's own heap, which the port does not carry, so they come back in
the step's `detail.unported` with what `probe 92` measured rather than being skipped:

```
[p92] f=590 g330 70FD 50FE 0000 0010 0010 0000 | a 8025EBF4 70FD 50FE 0000 0010 0010 0000
      70FD 50FE C800 02EA 0000 0000 0000 0000 0000 0010 0010 0000 ... | d 8026F46C 0100 ...
```

The record holds the routine's values at `+0`..`+7` and `+0xA`..`+0x11`, but `+8`/`+9` are already
`0xC800`/`0x02EA` when it lands and `[r2+0x318]+0` reads `0x0100` rather than the `1` the routine
stored - the frame code is writing the same structures, which is why they are reported and not
asserted. The final RAM dump holds zeros there for the same reason.

### When it runs

`probe 92` samples every frame from 500 to 620 and prints only the changes: the six halfwords are
absent at frame 500 and present at frame 590. So the routine runs **after the console is up** (section
24's frames 352-372) and after the boot's other 2D writers, unlike `0x80002CE4` (frame 213).

So the machine's order is: `0x80002CE4` and `0x80002D50` at frame 213, the console at 352-372,
then the init calls from 440 on - and this routine at ~580 as one of them.

`boot.js` runs its stages in that order, so the boot's **end state is one moment**: this routine's
values in both the global block and the register file (probe 91/92, frames 590-700). What frames
420/460 capture is an earlier moment, so the boot records it rather than re-creating it:
`boot.snapshot` (`two-d-snapshot.js`) copies the register file, tile RAM, every char bank and
`global+0x330..+0x33A` right after the console stage, before the first init call. Two moments,
never a mixture of fields from both.

### The measured check

`tools/verify-console.mjs` reads `boot.snapshot` for the compared frames and the bus for the
boot's end state:

```
2D view (0x80002288 -> 0x800282D0): end state global+0x330 fd70 fe50 0000 1000 1000 0000,
regs 0x20-0x2A fd70 fe50 0000 1000 1000 0000 (probe 91/92, frames 590-700);
recorded moment regs 0x20-0x2A fd70 0e50 0000 1000 1000 0000, global+0x330
0000 0000 0000 0000 0000 0000 (frames 420/460, probe 94: the scroll is unchanged from
frame 214 and the geometry only arrives at ~470)
2D VIEW MATCH
```

Every frame comparison reads the same snapshot: registers 0x00-0x3F `0 differ`, char RAM
`0 of 262144` against both frames, the CLUT and tilemap `0`, and both renders `0 pixels differ`
(3688 and 4011 lit, as the captures). Before the snapshot existed, the boot's end state held this
routine's scroll next to a `global+0x330` from another moment - a pair the machine never has.

It also requires no unported call to be left between this step and `0x80002294` (§40 ports
the two that were there) and the three unported heap writes to still be reported.

Still unported from here: the heap writes above. `0x8000228C`, `0x80002290` and `0x8000229C` are
ported in §40.
## 40. The last three init calls: `0x8004FAF4`, `0x800506D8`, `0x80001158`

The three call sites §39 left open. None of them touches a device: two clear RAM the port does not
carry and the third is two instructions with no effect at all, so what is portable is the writes'
addresses and values - and that is what the port returns and what the check compares.

### `0x8004FAF4` - the object table

```
8004faf4  lwz   r0,0x0570(r2)     r0 = [r2+0x570] = 0x80300A3C (probe 95, frame 500)
8004faf8  lwz   r3,0x0574(r2)     r3 = [r2+0x574] = 0x80300B5C
8004fafc  addic r4,r0,-8
8004fb00  stw   r0,0x0000(r3)     head <- the table's own address
8004fb04  li    r0,6 / 8004fb08 mtspr ctr,r0
8004fb10  stw   r0(0),0x002C(r4)   then
8004fb14  stwu  r0,0x0030(r4)        two words per record, four bytes apart
8004fb18  bdnz  0x8004FB10          six records, 0x30 bytes apart
```

Twelve words are zeroed at `table + 0x24 + 0x30*i` and `+ 0x28 + 0x30*i`, and the head at
`0x80300B5C` becomes the table's own address - an emptied list whose head points at its first
record. Probe 95 reads exactly that: `tail[0] = 0x80300A3C` at frames 600, 620 and 700. The twelve
words were already zero at frame 500, so the probe shows where they are, not when they changed.

Its other caller in the image is `0x800895DC`, so the game resets the list as well as the boot.

### `0x800506D8` - the game-state bytes

```
800506d8  li    r0,4 / mtspr ctr,r0
800506e0  lwz   r5,0x058C(r2)     r5 = 0x80300B6C
800506ec  sth   r0(0),0x0120(global)
800506f0  stb   r0,0x0114(global) / 800506f4 stb r0,0x0115(global)
800506f8  stb   r0,0x011C(global) .. 80050704 stb r0,0x011F(global)
80050708  lwz   r3,0x0590(r2)     r3 = 0x80300B74
80050710  stw   r0,0x0000(r3)       0x80300B74 <- 0
80050714  li    r3,0xFF / 80050718 stbu r3,0x0001(r4)   0x80300B70..0x80300B73 <- 0xFF
80050720  stw   r0,0x0000(r5)       0x80300B6C <- 0
```

Two callers in the frame code (`0x800890A4`, `0x80089104`) besides the boot, and the image has
getters for the same bytes - `0x8004FB50` reads `global+0x114` signed, `0x8004FB70` counts the set
bits of `global+0x11F` up to 4 - so these are flag bytes and a status block. What the flags *mean*
is not established and is not claimed.

Probe 95 places it between frames 580 and 600: the block at `0x80300B6C` reads
`00000000 FFFFFFFF` at frames 600, 620 and 700. The global byte at `+0x115` reads `01` at frame
600, though - the frame code writes it in the same window - which is why the check compares this
routine's writes and not the boot's end state.

### `0x80001158` - `isync`

```
80001158  isync
8000115c  blr
```

An instruction-stream barrier with no bus effect and no RAM write. The port has no instruction
cache to synchronise, so there is nothing to model; the step exists so the call list is complete.
`0x80002298`'s `sync` is the same kind of thing and was already named as no bus effect.

### The measured check

`tools/verify-console.mjs` compares the two write lists and the block against probe 95:

```
last calls (0x8000228C/0x80002290/0x8000229C): object head 0x80300a3c at 0x80300b5c,
12 zero record words, status block 00000000ffffffff at 0x80300B6C, slot 0,
isync 2 instructions / 0 bus writes (probe 95, frames 580-600), stage init-complete
BOOT CALLS COMPLETE
```

It also requires the boot to report `init-complete`, 16 steps, 0 unported and `next: null`, and the
global bytes `0x114`/`0x115`/`0x11C`/`0x11F`/`0x120` to be zero after the step. The port carries
no storage for `0x80300A3C`, `0x80300B5C` or `0x80300B6C`, which is named in each step's
`detail.unported`, alongside the frame-code callers that reset the same state.

### Where the boot stands

With these, all sixteen of the boot's init steps are ported and the only call left in
`BOOT_INIT_CALLS` is the conditional `0x80002228 -> 0x80052554` (the default-settings call, skipped
because this cabinet's record is present), so `bootSequence` reports `init-complete` - the stage the
machine never leaves, since `0x800022B0` loops.

That is the boot's call list, not the game: nothing here fills the work queue, drives the Voodoo or
reads an input. The next measurable step is the frame path (§19), not another init call.
## 41. The frame path: `0x80000500` -> `0x8000202C`, and what crosses to the Voodoo (probes 96-98)

§19.6 listed the frame path first and said "nothing here exists yet". This section ports the host
half of it and draws the line where the evidence stops: the dispatcher, the per-vblank builder with
every helper it calls, and the channel model for the shared RAM the DSP reads. The DSP program
itself and the Voodoo are still not ported, and nothing below claims a picture.

Probe 96 sampled all of it every frame from 500 to 800, probe 97 the comm register and the
descriptor's handshake bytes from 588 to 640, probe 98 the list's first 32 bytes from 590 to 604.

### 41.1 `0x80000500`: the dispatcher

```
80000528  mfdcr r31,exisr
8000052c  andi. r30,r31,0x0010      ; EXT0 -> 0x8000202C
80000534  andi. r30,r31,0x04000000  ; SPUT -> 0x800A7E54
8000053c  andi. r30,r31,0x00100000  ; DMA3 -> 0x800A7F44
80000544  b    0x80000594           ; and 0x80000594 is `b 0x80000594`: a wedge
80000560  wrteei / lmw / mtspr / mtcrf 0xFF / mtspr srr0,srr1 / rfi
```

The chain is ordered, so EXT0 wins a frame where several bits are pending. §16 measured the
pending set: `0x10` only, from frame 590 on - the vblank arm is the only one this cabinet takes.
The two other handlers are named in `dispatchExternal` and not modelled (§15 establishes what they
are). The port has no DCR file, so it takes the EXISR value as an argument.

### 41.2 `0x8000202C`: the counter and the two gates

```
80002030  lwz r3,0(r2) / lwz r3,0(r3)   ; [[r2+0]] = the word at 0x80250000
80002040  cmpi r3,0
80002054  bne 0x80002064               ; set -> count
80002058  b    0x80006720              ; clear -> the CG handover only, no counter write
80002064  stw r3,0x30(r31)             ; global+0x30 = counter + 1
80002070  mtcrf 1,r3 / bso cr7,0x800020E8   ; CR7[SO] = bit 31 -> odd counters skip the build
80002078  lhz r3,2(r31) / bne 0x800020E8    ; global+2 must be 0
```

That flag word is the boot's own: `0x800022A8` is `li r0,1` / `stw r0,0(r31)` with `r31 = [r2+0]`.
Probe 96 reads it at `0` for frames 500-590 and `1` from 591, which is why no list appears before
the EXT0 era even though the ISR is installed.

`mtcrf 0x01` puts the counter's low nibble in CR7, so `bso` tests bit 31 - the counter's LSB. The
build happens on **even** counters, and the second gate at `0x80002110` tests the same bit again.

### 41.3 The three list writers and the handshake

```
800020A8..800020B4   cursor += 2; sth 2,0(cursor-2)      ; this frame's marker
800090A8 -> 800065B0 (comm byte 3 ^ desc+0x24) & 0xC0    ; does the board agree?
  0 when it agrees -> 80009050:
     sth 0,0(cursor); cursor += 2; cursor = 0x78000000
     bl 0x80006500: desc+0x24 ^= 0x80; desc+0x26 ^= 0x0100 (= comm bit 24, the bank)
                    sth (shadow|0x0400) then (shadow) at 0x780C0000   ; bit 26 = DSP IRQ1
  non-zero        -> 80008F78: cursor = 0x78000000 only
```

Probe 97 measured the descriptor's two bytes: `0x00`/`0x3013` and `0x80`/`0x3113` alternate from
frame 591 on, and the comm register reads `0x00800000`/`0x00800080` in step. The byte the routine
compares is `0x780C0003`, whose value the DSP writes - the ack is the firmware's, so the port takes
it as an input.

### 41.4 Commit, header, record

```
800090FC  bl 0x8000A948        ; 0x8000A948 is `stb r3,0x34A([r2+4])` and nothing else
          -> [r2+0x24] == 3 ? flag = 0 and the byte is cleared : flag = 1
800020BC  lbz r3,0x34A(r31) / beq 0x800020E8
8000F908  sth 3,0; sth 0x100,2; sth 0xC0,4; sth 0x100,6; sth 0xC0,8; sth 0xFE45,A; sth 0xFE45,C
          cursor += 0x0E                     (the global+0x3C == 0 form; 0x8000F964 is the other)
8000EFCC  returns 0 only for ([r2+0x88]+0x18, +0x1C) == (0x100, 0xC0); probe 97 reads (0,0), so 1
80008F9C  sixteen bytes: 0001, r3>>16, r3, FFFF, r11>>16, r11, r0>>16, r0
          r0 = desc+0x10; r11 = (r0 & ~0x600) | 0x600; r3 = [global+0x304]; cursor += 0x10
```

`0x800020E8` then calls `0x8004E068` on every path (reads `[r2+0x564]` and the `0x7D002F80`
window, not ported), and the gate's second half runs on even counters: `global+2 = 1`,
`global+0x34 += 1`, `0x80001560`, the seven calls `0x8000C704 .. 0x80089148`, three stores at
`0x7D010006` (`0`, `0`, `0x80` - the watchdog, `hornet.cpp`'s sysreg case 6), `global+2 = 0`. The
seven calls are game code and are named rather than stubbed; the watchdog writes are recorded and,
where the port's map has no device, not performed.

### 41.5 The measured frame

| frame | counter | `global+0x34` | cursor | `0x78000000..` |
|---|---|---|---|---|
| 590 | `FFFFFFFF` | 1 | `78000000` | game-code bytes, no header |
| 591 | `00000000` | 2 | `78000020` | the 32 bytes below |
| 592-594 | `1`..`3` | 2 | `78000020` | unchanged |
| 595 | `4` | 3 | `7800002C` | the game code moved the cursor |

```
00020003 010000C0 010000C0 FE45FE45   the marker + 0x8000F908's seven halfwords
00010000 0000FFFF 0003467B 0003467B   0x80008F9C's record, ending on descriptor+0x10
```

Starting from frame 590's own values the port produces frame 591's cursor and those 32 bytes byte
for byte. The counter series is checked separately: probe 96 frames 594-619 give
`(counter, global+0x34)` = `(3,1) (4,2) (5,2) ... (1C,E)`, and replaying that window one vblank at
a time reproduces all 26 pairs - the second counter increments on even counters and only those.

### 41.6 What crosses to the DSP

`cgboard.js` hands the DSP the bank the host is *not* looking at (`bank ^ 1` in `dspWordIndex`), so
`0x80009050`'s flip hands over the bank filled **before** it: the list the DSP walks is one frame
behind the one being built. The port's two-frame replay shows it - the DSP's bank is empty until
the next flip, then holds the previous frame's bytes.

From there the driver's own map is the whole contract (`sharc-stream.js`):

```
0x0400000-0x041FFFF  shared RAM        I4 walks this (probe 61)
0x2400000-0x27FFFFF  the Voodoo BAR    I0 takes 194 values here, I1 reaches 0x2480000
0x3400000..          the comm register
offset ^ 0x80000     konppc_device::voodoo_fifo_w
```

`0x2480000` is `0x80000` into the aperture, i.e. the BAR's register region (registers
`0x000000-0x3FFFFF`, framebuffer `0x400000-0x7FFFFF`, texture `0x800000-0xFFFFFF`), and the bridge's
`^ 0x80000` on that offset lands on register `0`. Probe 61 saw the pointer, not the write: probe 58
put taps on ranges the DSP demonstrably uses and counted zero, and the voodoo device exposes no
state, so what the firmware writes there is not measurable on this build.

### 41.7 What the port checks

`node tools/verify-frame.mjs` (exit 0):

```
dispatch EXISR=00000010 -> ext0 (0x8000202c)      ; and 0x04000000 -> sput, 0x00100000 -> dma3,
                                                  ; 0x04100010 -> ext0 (order), 0 -> wedge
flag clear: counter 0xffffffff (unchanged), cursor 0x78000000, handover 0x80006720
frame 590->591: counter ffffffff -> 0, cursor 0x78000000 -> 0x78000020, handshake 0x80009050
  machine 591: 00020003 010000C0 010000C0 FE45FE45 00010000 0000FFFF 0003467B 0003467B
  port    591: 00020003 010000C0 010000C0 FE45FE45 00010000 0000FFFF 0003467B 0003467B
parity: 27 frames replayed, 26 pairs compared (counter 3..1C against probe96), series match
handshake: agree=0 disagree=0x80, shadow pair 0x3013/0x00 -> 0x3113/0x80
channel: 16 halfwords attributed; DSP bank before the flip is empty, after the next flip it holds
         the previous frame's 14/16 halfwords; 0x2480000 -> registers offset 0x80000 (^0x80000 = 0x0)
FRAME PATH MATCH
```

(The 14/16 is the record's two zero halfwords: `[global+0x304]` is 0 on this cabinet.)

### 41.8 What is still missing, and one correction to §19

- **The DSP program.** It reads the list through `I4` and forms BAR addresses through `I0`/`I1`;
  turning the halfwords into Voodoo register and FIFO writes is its job and is not ported. Nothing
  here decodes an opcode, because only the 16 halfwords the host writes itself have proven writers.
- **The ack.** The byte at `0x780C0003` is the firmware's, so the port takes it as an input.
- **The Voodoo.** Register table, PCI FIFO, rasteriser, 2 MB framebuffer, 4 MB TMU, vblank swap.
- **The game code.** Between this routine and the 0x2E00 bytes §19.2 attributes to a frame, the
  vertices are the game's; the head above is all `0x8000202C` itself contributes.

Correction: §19.5 read `[r31+0x30]` as "one increment per frame, 2880 frames, 2880 increments".
Probe 96 shows the increment is per *interrupt*, which is the same thing only once EXT0 is enabled -
the counter is `FFFFFFFF` (never written) at frames 500-590 - and that the list is built on even
counters only, not on every frame. The cursor alone cannot show the cadence - the game code moves
it between frames - which is why the check uses the counter pair rather than the cursor.
### 41.9 Wiring it to the machine the port already has

The frame path is no longer reachable only through a private CG window. `frameBusFrom(bus)` adapts
the real bus - `sysreg.js`'s `createBusStub`, the one the boot runs on - to the five accesses the
routine makes, and adds nothing: `0x78000000`/`0x780C0000` already go to that bus's `CgBoard`, and
`0x7D010000-0x7D01FFFF` already go to the sysreg handlers. `0x74000012` turns out to be the K037122
register file, so the handover's register write lands on a modelled chip rather than a hole.

`createFrameRunner(bus, settings)` is the whole frame loop:

```
const runner = createFrameRunner(bus, settings);
runner.vblank();            // EXT0 -> 0x80000500 -> 0x8000202C
```

It takes the global block from the boot's own settings object (`settings.global`) and seeds the
descriptor the way `0x800090BC` leaves it (`+0x10 = 0x000306F9`, cursor `0x78000000`). Its
`bootFlag` is `1` because `0x800022A8` writes it just before `0x800022B0`; that word is at
`0x80250000`, four bytes below the modelled global block, so the port reports it instead of storing
it. `0x80006720` is not re-implemented here - it is `boot.js`'s `handoverToCg`, the same routine the
boot runs as its last init call (§27).

`verify-frame.mjs` now ends by booting the saved cabinet and driving four vblanks on that same bus:

```
end to end: boot init-complete on the real bus, 4 vblanks -> counters 1,2,3,4, built 0,1,0,1,
            cursor 0x78000020, 2D chip state unchanged
  list head on the real bus: 00020003 010000C0 010000C0 FE45FE45 00010000 0000FFFF 000306F9 000306F9
```

The list is built on the even counters and only those, the marker and header are the measured
bytes, the record ends on this cabinet's descriptor word (`0x000306F9`, not probe 98's `0x0003467B`
- the game updates `+0x10` between frames), the three watchdog stores and the handover's masked
pulse are present in the second frame's write list, and the 2D chip state captured before the
frames is byte-identical after them - the frame path writes shared RAM, the comm register and two
registers, and nothing else.
## 42. The vblank cadence: 17,120 us a frame, measured (probe 99)

§19.1 quoted the Voodoo screen timing as 644 x 428 = 275,632 clocks, i.e. 17.227 ms and 58.05 Hz.
That is `hornet.cpp`'s static configuration, and probes 133-134 show the first 513 frames really do
run at it - but it is not the timing the port models, because the Voodoo reprograms the screen at
frame 514. From there the period is **17,120 us exactly**: probe 99 sampled `manager.machine.time`
on every frame from 560 to 700, all of it after the switch, and every frame is 17,120 us after the
one before, 140 frames in a row.

```
[p99] f=560 secs=9  atto=642091000000000000
[p99] f=570 secs=9  atto=813291000000000000     ; +0.171200 s per 10 frames
[p99] f=590 secs=10 atto=155691000000000000
[p99] f=600 secs=10 atto=326891000000000000     ; global+0x30 = 00000009
[p99] f=700 secs=12 atto=38891000000000000      ; global+0x30 = 0000006D
```

17.120 ms is 273,920 clocks at 16 MHz, and 273,920 is **640 x 428** - with `hbstart - hbend` =
553 - 41 = 512 visible columns and `vbstart - vbend` = 411 - 27 = 384 visible rows, exactly the
512x384 the driver reports. 275,632 clocks would put the frames 107.2 us further apart, which 140
frames would show as 15 ms of drift; there is none, and every 10-frame delta is the same 171,200 us.

Where the 644 becomes 644-at-25-kHz: `hornet.cpp`'s `set_raw(64_MHz/4, 644, 41, 553, 428, 27, 411)`
is 275,632 clocks at 16 MHz, 17.227 ms, and that is what the first 513 frames run at. `probe133`
sampled `manager.machine.time` every frame from 505 to 535: frames 505-513 are 17,227 us apart and
513 -> 514 is the first 17,120 us interval, so the screen object is reconfigured during frame 513.
The caller is `voodoo_1_device::reg_video_w` (voodoo.cpp): on any write that leaves hSync, vSync,
backPorch and videoDimensions all non-zero it calls `recompute_video_timing()`, which picks the
monitor rate nearest the current period out of 15.75, 25 and 31.5 kHz and calls
`screen().configure(htotal, vtotal, visarea, 1/rate * vtotal)`. Its logerror lines, from error.log
after a `-log` run, give the values it used:

    [:voodoo0] hSync=39-603, bp=42, vis=512  vSync=6-422, bp=27, vis=384
    [:voodoo0] Horiz: 42-553 (644 total)  Vert: 27-410 (428 total) -- [:voodoo0] Medium resolution, 58.411215 Hz

So the screen after frame 514 is 644 x 428 at the **25,000 Hz** medium-resolution line rate:
428 / 25,000 = 17,120 us exactly, and the horizontal total is still **644**, not 640. Probe 134
confirms the visible area does not move (the Lua `screen.width`/`screen.height` properties read
512 x 384 either side of the switch); `device.state` is reachable from Lua but only under uppercase names
(`PC`, `I0`-`I8`, `R0`-`R15`; probe 158), and the totals are derived by MAME rather than stored, which is
why they came from its log and not from the probe. MAME snaps to a standard monitor rate rather than
deriving one from the pixel clock, so 644 x 428 at 16 MHz (24.845 kHz) is not where the 17,120 comes
from - it is 428 lines at 25 kHz. That is what `vblank.js` now says; the microsecond value it uses
is unchanged, which is why no check moved.

The same probe measures the second half of the cadence claim: the frame counter at `global+0x30`
advances exactly once per frame - 9 at f600, 0x13 at f610, 0x1D at f620, ... 0x6D at f700, i.e.
`counter(f) = counter(600) + (f - 600)`. §16 had already measured EXISR holding `0x10` and nothing
else, so a frame and one delivery of `0x8000202C` are the same event on this cabinet.

### 42.1 The model

`port/src/vblank.js`:

```
const periodUs = (428 * 1_000_000) / 25_000  = 17_120        // exact, no rounding
const hz       = 25_000 / 428                 = 58.4112...
```

Integer microseconds, because the period divides exactly - which is what makes a long run drift-free
without a remainder: 200 frames advance `nowUs` by exactly 200 x 17,120 and leave the next vblank at
201 x 17,120. `advanceClock(clock, us)` returns every vblank that fell inside the span, each with the
instant it happened, so a 39,240 us step delivers two frames and a 17,119 us step delivers none.

The runner uses it instead of being told when to fire:

```
const runner = createFrameRunner(bus, settings);
runner.advance(17_120);   // exactly one EXT0 delivery, at 17,120 us
runner.runFrames(4);      // four frames of time -> four deliveries
runner.vblank();          // a single immediate delivery, for probes and negative tests
```

Each delivery dispatches through `0x80000500`, so the counter, the two gates and the list follow the
clock rather than the caller's loop.

### 42.2 What the check holds it to

`node tools/verify-frame.mjs` (exit 0), against probe 99's own numbers:

```
cadence: 273920 clocks/frame at 16 MHz = 17120 us = 58.4112 Hz; probe99 measured 17120 us over 140
         frames, stamps exact, counter one increment per frame
clock: nothing at 17119 us, one delivery at 17120 us, 2 in a 39240 us jump, 200 frames with no drift
       (200 deliveries, next at 3441120)
runner cadence: half a frame -> 0 deliveries, one frame -> 1 (frame 1, built false), three more -> 3,
                counter now 4
end to end: boot init-complete on the real bus, 4 frames of time -> counters 1,2,3,4, built 0,1,0,1,
            cursor 0x78000020, 2D chip state unchanged
```

"stamps exact" is the frame-number check: every sampled frame `f` satisfies
`t(f) - t(560) == (f - 560) x 17,120 us`, so the model puts the probe's frames at the probe's
instants, and the 140-frame span re-derives the same period the model uses. The counter series is
checked the same way, one increment per frame across the 100 frames from 600 to 700.

### 42.3 What is still not timed

The runner says *when* a vblank happens; it does not yet say when anything else does. The DSP side
of a frame (the list it walks, the Voodoo commands it issues, the swap) has no model, so a frame of
the port's time is the host's half of it and nothing more. The other two interrupts - SPUT and DMA3 -
are dispatchable but not scheduled, and there is still no exception-frame model (`0x80000500`'s
save/restore and `rfi` are named, not executed).
### 42.4 Who writes the Voodoo's video registers (probes 136, 139, 140, 142, 145, 150, 153, 156, 158, 159, 161)

**Which instruments work, and which do not.** Four channels exist and two work. Lua *reads* through the SHARC's
data space work, and probes 139, 140, 153, 156 and 159 are built on them. Write taps do not work on that space:
the instruction trace of probe 150 holds 36 writes to `0x03400000` in frames 505-517, where probe 145's tap on
`0x3400000-0x34000FF` counted zero in exactly those frames, and the `0x2400000` write taps tried earlier were
silent for the same reason. **Tap zeros on the DSP are worthless, and nothing below rests on them.** The
PowerPC aperture tap does fire - 447,032 writes over the run - so its silence in the frames that matter is
evidence. The debugger's `trace` command works and writes a readable instruction log; its stop hooks -
watchpoint actions, trace actions, pc breakpoints, single-step - do not, which is recorded below.

**What the log fixes.** With `-log`, MAME reports the writes and the decode that follows them:

```
[:voodoo0] ':dsp1' (02028C): Unexpected write to register vRetrace[1.81] = 00000000
[:voodoo0] ':dsp1' (02028C): Unimplemented write to register maxRgbDelta[1.8C] = 00000000
[:voodoo0] hSync=39-603, bp=42, vis=512  vSync=6-422, bp=27, vis=384
[:voodoo0] Horiz: 42-553 (644 total)  Vert: 27-410 (428 total) -- Medium resolution, 58.411215 Hz
[:voodoo0] yoffs: 27 vsyncstart: 422 vsyncstop: 0
```

`reg_video_w` recomputes only when hSync, vSync, backPorch and videoDimensions are all non-zero, and
`recompute_video_timing()` prints the values it was handed, so those four words are in the register file at that
instant. Only the two invalid neighbours log, which is why the writes show up as two strays.

What the file holds, decoded with the Rev1=false layout of `voodoo_regs.h`:

| register | word | fields | derivation |
| --- | --- | --- | --- |
| hSync `0x220` | `0x025B0027` | on 39, off 603 | htotal = 603 + 39 + 2 = **644** |
| vSync `0x224` | `0x01A60006` | on 6, off 422 | vtotal = 422 + 6 = **428** |
| backPorch `0x208` | `0x001B0028` | h 40, v 27 | read back at frame 516; recompute is handed `horizontal + 2`, hence the logged `bp=42` |
| videoDimensions `0x20C` | `0x01800200` | 512 x 384 | read back at frame 516, unchanged across the switch |

The 25 kHz is not one of them and no instruction writes it: `recompute_video_timing()` compares the period the
screen already has against the 15.75, 25 and 31.5 kHz standards times `vtotal` and takes the nearest - 25 kHz x
428 against 17,227 us. The game programs 644 x 428; the snap turns that into 58.411215 Hz.

**No resident table, and a memory test that is not the mode set (probes 136, 139, 140).** Probe 139 reads the
four words out of data memory: 0 hits in internal `0x00020040-0x0007FFFF`, in shared `0x00400000-0x0043FFFF`,
in `0x03000000` and in `0x03600000`, and 0 hits in shared RAM at the sample instants 500, 505, 508, 511, 513 and
516. Those are frame boundaries, and sampling cannot see inside a frame - the packet behind the mode set is in
fact transient there (below) - so this rules out a resident table, not a one-frame one. The only place the words
exist in readable SHARC space is the register file itself, which reads back `0x01800200` and `0x001B0028` at
every chipmask (probe 140; hSync and vSync have `invalid` read handlers, so their words stay derived from the
logged fields). The same probe dates the mode set: both readable registers are 0 at frames 500-513 and
programmed at 516.

The DSP's window code includes a memory test, and that test holds the only store in the image with a *direct*
window address. Every other window access goes through `I1`: the register write at `0x020293` and the copy loop
at `0x020282-0x020289`. Probe 136 dumps and disassembles the whole program space `0x000000-0x02FFFF`: code
exists in only two pages, `0x20000-0x20FFF` and the `0x28000` shadow buffer. In it, `I1 = 0x02400000`,
`LCNTR = 0x1000`, `DO { CALL 0x020041; DM(I1,M1) = R5 }` with `M1 = 1` sweeps every chipmask/register pair -
but every iteration stores the output of a pseudo-random generator (`0x020000`: `R1 = R1 * 0x5D588B65;
R1 = R1 + 0x0019660D; R5 = ROT R1 BY 16; R5 = R5 XOR R0`), seeded `R1 = 0x12345679`, mirrored into the `0x28000`
shadow buffer and read back and compared byte-wise (`0x020160-0x020175`, error call on mismatch). The trace
confirms it: none of that loop's PCs (`0x02013E`, `0x020185`, `0x0201CF`, `0x0201FD`, `0x02027C`) executes in
the traced frames 505-517.

**Not the PowerPC (probe 142).** The aperture tap that does work counts 447,032 writes over the run and 0 in
every frame of 505-520 - none with low bits in the video span `0x200-0x23F`, none anywhere else either. So the
mode set does not travel the PPC/konppc wire.

**The store, named (probe 150).** The trace of `:dsp1` over frames 505-517, in the same run that shows the
registers go from 0 to programmed, holds:

```
02028C: I0 = 0x00400000
02028D: CALL (0x000202B8)
02028E: R12 = R12 XOR R12,  I1 = R1
02028F: CALL (0x000202B8)
020290: R11 = R1
020291: CALL (0x000202B8)
020292: R13 = DM(I0, M1)
020293: DM(I1, 0x00) = R11
```

The write is the **indexed store at `0x020293`**, `DM(I1, 0x00) = R11`. `I1` is assembled one instruction
earlier from two 16-bit halves the subroutine at `0x0202B8` reads at `I0 = 0x00400000` - first read into `R0`,
second into `R1`, combined as `R1 = R1 OR LSHIFT R0 BY 16`, so the *first* word is the high half - and `R11` is
the value the preceding call returns. Register index and data both arrive from that buffer, which is why none of
the four words is a literal in program text, why the only direct `0x24xxxxx` store in the image belongs to the
memory test's sweep, and why the direct-address grep finds nothing. It also explains the logged pc: `0x02028C`
is the routine's entry, one instruction before the call chain that performs the store.

**The packet, and the dump that disagrees with it (probes 156, 158, 159).** The halves at `0x400000`/`0x400004`
assemble `0x02483F80` at every frame boundary, which is not the hSync address - and the reason is measured, not
argued. Probe 158 found the DSP's state names are simply uppercase (`PC`, `I0`-`I8`, `R0`-`R15`; lowercase
lookups returning nil was a naming slip, not an API limit), so probe 159 reads them directly: `M1 = 1` and
`I0 = 0x400002` at every frame 505-517, which pins the base at `0x400000` and the stride at one word, exactly as
the code implies - two reads advance `I0` from `0x400000` to `0x400002`. The same frames read `I1 = 0x2480000`
and `R1 = 0x2480000`, so the pointer actually consumed is `0x02480000`: neither `0x02483F80` nor `0x02400188`.
Buffer and live pointer disagree because the copy loop at `0x020282-0x020289` uses that same head as source
packet *and* destination, so by the next frame boundary it holds `0x00000248`/`0x00003F80` - words the routine
wrote, not the pair it last read. The state register is the measurement; the buffer is stale by the time a frame
ends.

That also fixes the shape of the register writes. The logged writes at pc `0x02028C` are `vRetrace[1.81]` and
`maxRgbDelta[1.8C]` - `0x2400181` and `0x240018C`, whose halves are `0x0240`+`0x0181` and `0x0240`+`0x018C`: a
constant high half `0x0240` (the window base `0x02400000`) with a low half that walks `0x81`, `0x8C`. It is the
same pattern the live `0x0248`/`0x0000` shows for the copy loop's source, `0x02480000`. The packet carries the
low half of a window address; the high half is the base. An hSync write would arrive as `0x0240`+`0x0188`.

Independently, a sweep of the whole shared buffer at frame 516 - when the mode set is already visible - finds
no word equal to `0x02400188`, `0x025B0027`, `0x0240` or `0x0188` anywhere in `0x400000-0x43FFFF` (probe 156),
which fits a packet written and consumed inside a single frame.

Two limits, stated as limits. The measurement does not catch the register-write routine in flight - every frame
boundary in 505-517 is either the idle loop (`PC = 0x02003C`) or the copy loop (`PC = 0x020287`, with `R11`
holding display-list-shaped values such as `0x18000040`, `0x186000E0`, `0x10033108`), so `I1` at the instant of
the hSync store is still inferred from the logged addresses. And while the run's log holds no chipmask-`0xF`
line at all - one `vRetrace[1.81]`, one `maxRgbDelta[1.8C]`, nothing else - reading that as "the DSP never wrote
`0x2483F80`" assumes MAME logs every unhandled window write, which this section has not measured. Treat it as a
consistent absence, not a proof.

**The register capture, and why it is blocked (probes 153, 161).** Every stop hook this build exposes was tried
at `0x020293` and every one is shut. A `trace` action does not execute: `trace dumps/p152.tr,:dsp1,,{ tracelog
"MARKA" }` writes no marker line at all, with or without format arguments, while the trace file otherwise fills
normally. A watchpoint action does not execute either: `wpset 0x3400000,4,w,1,,{ set 0x500000=0xDEADBEEF ; g }`
returns success and installs, but the marker in shared RAM stays 0 across the window even though the trace shows
36 stores to that address - the same class of failure as the taps, which is why the watchpoint route was
abandoned rather than called inconclusive. A pc breakpoint and single-step are inert too (next paragraph). What
remains is Lua reads, which run at frame granularity: the first 64 dwords of shared RAM read `00:00000248
01:00003F80 05:00000140 0A:00004300 0B:00004180 ...` identically at every frame 505-517, and nothing in that head
is a window pointer, so the packet is not resident at a frame boundary - it exists only while the routine runs.

**Breakpoints and stepping are inert; the halt works only in a pristine console (probe 161).** A pc breakpoint
runs in the CPU core rather than in the memory taps, and stepping is the other way to stop on a single
instruction, so both were tested - in three phases, because they interact. With the DSP focused and two bpsets
installed, `bpset` reports success for both, the frame counter passes 503 to 517 straight across the 23
executions of `0x020293` that the trace counts in frames 505-517, and the action's marker plus `I1`, `R11` and
`PC` all stay zero at frames 504 and 505: nothing fires, nothing runs. The halt is no better there - at frame 506
`execution_state = "stop"` reads back `stop` while the machine runs on to 517, which is why a read-back is not
evidence of a halt. Focused without breakpoints the assignment reads back `run` and the machine again keeps
going, while `step` and `step :dsp1` both leave `PC` exactly where it was, so the CPU never advances an
instruction. Only in a pristine console - no `focus`, no `bpset` - does the halt take effect: frame 507
completes, nothing follows, and the run has to be killed. The rule this section settled on applies to every
instrument here: the frame counter is the evidence, not the command's return value or the state it claims.

**What remains open.** Which packet put `0x025B0027` in `R11` with `I1 = 0x02400188`, and who fills shared RAM
with it. On a build whose trace actions execute, one line settles it: `trace dumps/x.tr,:dsp1,,{ tracelog
"pc=%X i1=%X r11=%X", pc, i1, r11 }` over frames 505-517, then read every `pc=20293` line. The mechanism, the
instruction and the date are measured; the packet's origin is the open end, and it is open because the
instrument needed for it does not fire in this build, not because the evidence conflicts.

## 43. The channel's tables, now only in prose

`sharc-stream.js` held two tables and a decoder that no code path used: they were description
wearing code clothes, and one of them (`annotateHead`) restated three addresses a reader can find
here instead. The module now keeps only what behaves - `listForDsp`, which is the `bank ^ 1`
handover rule - and `CHANNEL_UNPORTED`. The tables live here from now on.

### 43.1 The SHARC's address map (`hornet_state::sharc_map`, hornet.cpp 1057-1066)

| DSP address | what | handler |
|---|---|---|
| `0x0400000-0x041FFFF` | the 128 KB of CG shared RAM the host sees at `0x78000000` - `I4` walks it | `konppc::cgboard_shared_sharc_r/w` |
| `0x0500000-0x05FFFFF` | the DSP's private work RAM | plain RAM |
| `0x2400000-0x27FFFFF` | the Voodoo's 16 MB PCI BAR | `k033906::memory_r/w` |
| `0x3400000-0x34000FF` | the comm register the host writes at `0x780C0000` | `konppc::cgboard_comm_sharc_r/w` |
| `0x3500000-0x35000FF` | the bridge's own register window | `konppc::cgboard_k033906_r/w` |
| `0x3600000-0x37FFFFF` | the 2 MB CG board ROM | banked ROM |

### 43.2 The Voodoo's decode inside that BAR (`voodoo_1_device::core_map`)

| BAR offset | what | note |
|---|---|---|
| `0x000000-0x3FFFFF` | registers, 4 bytes each | FIFO from `0x400`, `status` at `0x000` |
| `0x400000-0x7FFFFF` | linear framebuffer | 2 MB (`set_fbmem(2)`) |
| `0x800000-0xFFFFFF` | texture memory | 4 MB (`set_tmumem(4,0)`) |

`konppc_device::voodoo_fifo_w` applies `offset ^ 0x80000`; probe 61 saw the DSP's `I1` reach
`0x2480000`, which is `0x80000` into the aperture, i.e. the register region with that translation
landing on register 0. What was written there is not measurable on this build (§41.6).

### 43.3 The frame head's writers

The port's `0x8000202C` writes 32 bytes a frame, and every halfword has one writer:

| offset | value | written by |
|---|---|---|
| `+0x00` | `0x0002` | `0x800020A8` (the marker) |
| `+0x02` | `0x0003` | `0x8000F908` |
| `+0x04` | `0x0100` | `0x8000F908` |
| `+0x06` | `0x00C0` | `0x8000F908` |
| `+0x08` | `0x0100` | `0x8000F908` |
| `+0x0A` | `0x00C0` | `0x8000F908` |
| `+0x0C` | `0xFE45` | `0x8000F908` |
| `+0x0E` | `0xFE45` | `0x8000F908` |
| `+0x10` | `0x0001` | `0x80008F9C` |
| `+0x12` | `[global+0x304] >> 16` | `0x80008F9C` |
| `+0x14` | `[global+0x304] & 0xFFFF` | `0x80008F9C` |
| `+0x16` | `0xFFFF` | `0x80008F9C` |
| `+0x18` | `r11 >> 16` | `0x80008F9C` |
| `+0x1A` | `r11 & 0xFFFF` | `0x80008F9C` |
| `+0x1C` | `[descriptor+0x10] >> 16` | `0x80008F9C` |
| `+0x1E` | `[descriptor+0x10] & 0xFFFF` | `0x80008F9C` |

with `r11 = ([descriptor+0x10] & ~0x600) | 0x600`. Past `+0x20` the bytes are the game's, which is
why no opcode beyond these is decoded anywhere in the port.

### 43.4 What the trim left

`sharc-stream.js` went from 153 lines to 37 (`listForDsp`, `CHANNEL_UNPORTED`, and the note about
which bank the DSP reads); `frame-path.js` lost the stand-alone CG window (`createFrameBus`) and two
constants nothing referenced; `verify-frame.mjs` lost three assertions that tested table literals and
kept the one that tests the handover (`listForDsp`'s bank view, the flip, the 32-byte length). The
frame path's behaviour is unchanged, and the three checks are green.
## 44. The game's list work after `0x8000202C`

`0x8000202C` builds the frame's first 32 bytes itself (§19). After that it calls eight routines
before it returns, on even counters only (`mtcrf 1,r3 / bso cr7,0x800020E8` skips odd counters):

    80002120  bl 0x8000C704        ; per-object update from the object table
    80002124  bl 0x80027F7C        ; the early-out on [r2+0x2A4]+0x27
    80002128  bl 0x8004F994        ; the drawer dispatch
    8000212C  bl 0x8000CFE4        ; the four lane slots
    80002130  bl 0x800505FC        ; the lane setup
    80002134  bl 0x80042FB4        ; the analog input read
    80002138  bl 0x80089148        ; the queue's phase machine
    8000213C  stw/ sth 0x7D010006  ; the watchdog record, three stores

### 44.1 What each one is, from its body

| call | body | ported |
|---|---|---|
| `0x8000C704` | `lwz r4,0x58(r2)`, `lha r9,6(r4)`, `lwz r10,0x60(r2)`, `rlwinm r5,r9,4,~0xF`, `addc r6,r10,r5`, `lwzx r5`, `lhz r7,4(r6)`, `lhz r8,6(r6)`, `lbz r6,0(r5)` - object fields, then a table at `[r2+0x60]` | no - object state |
| `0x80027F7C` | `lwz r7,0x2A4(r2)`, `lbz r7,0x27(r7)`, `stmw r13`, `cmpi cr1,r7,0`, `bnel cr1,0x80025014`; then walks `[r2+0x2B0]` and `[r2+0x2B4]` | no - game state |
| `0x8004F994` | `lwz r3,0x570(r2)`, `addic r29,r3,-0xC`, loop `lwzu r3,0x30(r29)`, `cmpi r30,6`; `lwz r4,-0x1C(r29)`, `rlwinm r3,r4,2,0x7C`, `lwzx r3,r31,r3`, `addc r3,r3,r28`, `cmpli r4,0x14`, `bgt`; `mtspr lr,r3 / blr` - a computed jump into the 21 handlers at `[r2+0x578]`/`[r2+0x57C]` | no - the renderer |
| `0x8000CFE4` | `lwz r5,0x1C30(r29)`, `cmpi r5,0xFF`; `lha r5,6(r29)`; four slots from `+0x0C14` with `+0x06` counts and `+0x01` flags; calls `0x8000C7CC`, `0x8000CDBC`, `0x8000CBFC`; nudges `0x80001540` and `0x80001488` with `0x4000000` | no - game state + CG board |
| `0x800505FC` | `stb r8(0),0x115(r10)`, `addic r3,r10,0x114`, `li r6,1`, four times `sthu r6,0x3EE` | yes |
| `0x80042FB4` | `li r3,0x7D002F80`, `lbz r4,-0x2F80(r3)`, `lbz r7,0(r31)`, `stb r7,1(r31)`, `subfic r5,r4,-1`, ... - the analog board's byte register and `[r2+0x218]` | no - input state |
| `0x80089148` | see 44.2 | yes |

### 44.2 The queue's phase machine

    80089158  lbz  r0,0x18(r31) / extsb. / cmpi cr1,r0,1
    80089168  beq  0x8008917C            ; 0 -> submit
    8008916C  beq  cr1,0x80089194        ; 1 -> the frame dispatch
    80089178  blr                        ; anything else: return
    8008917C  bl   0x800892A0              ; submit
    80089180  lbz r0,0x18(r31) / extsb / addic r0,r0,1 / stb r0,0x18(r31)   ; and count it
    80089194  b    0x800891E8              ; the frame dispatch

`0x800892A0` (`global+0x2C`): 0 -> `0x800890E0`, 1 -> `0x8008907C`, 3 -> `0x8005073C`, else
`global+0x2C = 0` and `0x800890E0`. `0x800891E8` does the same three-way, with `0x80093334` for
mode 0 (then tests `[r2+0x218]+0x0A` and sets the mode to 1) and `0x800893FC` for mode 1 (clearing
the mode if it returns 0). `0x800891C4` is the reset: `global+0x3C = 0`, `global+0x18 = 0`.

### 44.3 What it was measured doing

`probe102` sampled the queue every 300 frames (`global+0x18`, `global+0x13`, head/tail at
`+0x100`/`+0x104`, descriptor `+0x30`, cursor, list length):

| frame | global+0x18 | head/tail | cursor | list bytes |
|---|---|---|---|---|
| 600 | 1 | 0/0 | `0x78000000` | 0 |
| 900 | 1 | 4/4 | `0x7800000E` | `0x000E` |
| 1200 | 1 | 4/4 | `0x7800142E` | `0x142E` |
| 1500 | 1 | 4/4 | `0x780036DE` | `0x36DE` |
| 2100 | 1 | 4/4 | `0x78001AB2` | `0x1AB2` |
| 2600 | 1 | 4/4 | `0x78002F40` | `0x2F40` |

`global+0x13` stays 0, and `global+0x18` is 1 from frame 600 to 2600: one submission happened and
never repeated (probe88 saw the same: 0 until frame 590, 1 from 592). That is the port's phase
machine: `0 -> submit -> 1`, then frame dispatches for ever. The list starts at the 32-byte header,
grows to `0x142E` bytes by frame 1200 and to `0x36DE` by 1500 - the game's own drawers do the
writing, which is why the fixture at 1500 is the evidence for §44.4.

### 44.4 The nine objects of frame 1500's list

`tools/fixtures/list-1500.txt` is `probe102`'s dump of frame 1500: 7023 halfwords, `0x36DE` bytes.
Nine objects follow the `0002` marker, each with the same seven halfwords and its own EFCC pair:

| at | header | pair |
|---|---|---|
| `+0x0002` | `0003 0100 00C0 0100 00C0` | `F5B0 F5B0` |
| `+0x0010` | the same | `F5B0 F5B0` |
| `+0x0024` | the same | `F5B0 F5B0` |
| `+0x35DE` | the same | `FE45 FE45` |
| `+0x361A` | the same | `F5B0 F5B0` |
| `+0x3678` | the same | `FE45 FE45` |
| ... | three more | `F5B0` / `FE45` |

So `0x8000F908`'s last two halfwords are the object's EFCC pair, not a constant: the idle frame
writes `FE45` (probe 98) and the game's objects write `F5B0`. The port keeps `FE45` as its own
frame's pair and takes `pair` as a parameter for the game's objects
(`writeObjectHeader`, `game-list.js`).

Porting the drawers themselves (the 21 handlers at `[r2+0x578]`) is not done and is not claimed:
the bytes between object headers are the game's matrices, vertices and tables, which need the scene
state those handlers read. What is claimed, and measured, is that the header writer reproduces **all
nine** headers of a real late frame - 126 bytes - not just the idle frame's 32.
## 45. What the computed-jump table really drives, and the routine that does fill the list

The table at `[r2+0x578]` is `0x800AAC10`, and `[r2+0x57C]` is the addend `0x8004E414`
(`lwzx r3,r31,r3` / `addc r3,r3,r28` / `mtspr lr,r3` / `blr`). Twenty-one entries, but only seven
are distinct - the rest are `0x8004FAA8`, the loop tail:

| slot | entry | handler | what it writes |
|---|---|---|---|
| 0 | `0x8004F9FC` | `0x8004F57C` | object words to `0x7403xxxx` |
| 1 | `0x8004FA08` | - (inline) | `0x100` words to `0x74039000 + index*1024` |
| 2 | `0x8004FA70` | `0x8004EBBC` | object words to `0x7403xxxx` |
| 3 | `0x8004FA7C` | `0x8004EAEC` | `0x100` words to `0x74039000 + index*1024` |
| 4 | `0x8004FAA0` | `0x8004EA78` | `0x100` words to `0x74039000 + index*1024` |
| 10 | `0x8004FA88` | `0x8004F40C` | object words to `0x7403xxxx` |
| 20 | `0x8004FA94` | `0x8004F29C` | object words to `0x7403xxxx` |

Every one of them ends in `stwu`/`sth` at a `0x7403xxxx` address, or in a `bdnz` copy
(`8004eb34 lwzu r0,0x4(r6)` / `8004eb38 stwu r0,0x4(r4)`) to `0x74040000 + ((v<<10)&0xFFFFFC00)`.
**None of them writes `0x78000000`.** The handlers are the 2D chip's geometry feed, not the CG
display list, so no handler from this table can produce list matrices or vertices.

The list content after the 32-byte frame header comes from `0x8004BBE8` (called from `0x80048DCC`
and `0x80048E2C`), whose `0x8004BC30` stage is the object prologue:

    8004bc40  lwz  r6,0x18(r7)          ; the cursor
    8004bc48  addic r8,r6,0x0002 / sth r10(0x0C),0x0000(r6)
    8004bc50  stw  r8,0x18(r7)          ; cursor = c + 2
    8004bc54  addic r6,r6,0x0010 / stw r6,0x18(r7)
    8004bc6c  sth  r10(3),0x0000(r8)    ; the header starts at c + 2
    8004bc98..8004bcb0  sth 0x0100 / 0x00C0 / 0x0100 / 0x00C0 / 0xFE45 / 0xFE45

`probe102`'s frame-1500 list has exactly that at `+0x35DC`:

    +0x35DC  000C 0003 0100 00C0 0100 00C0 FE45 FE45

which is a `000C` command followed by an object header - the first list content after the frame
header that the port now reproduces. The port's `submitListObject` writes those eight halfwords from
the same instructions, and the check compares them against the machine's bytes.

Not done, and not claimed: the matrices and vertices. `0x8004BBE8` continues past `0x8004BCC8` into
`0x100`-word geometry built from `[r2+0x5F4]`, `[r2+0x5F8]`, `[r2+0x600]` and a call to
`0x8001219C`, and that is where the list's `000B`/`0023`/`0018` runs come from. It is a real routine
with real state, not a table dispatch, and it is the next thing to port if matrices are wanted.
## 46. `0x8004BCF4` onward: the record emitters, and where the fields come from

Past the `000C` prologue the same routine emits records off one cursor in `r11`, advancing
`[descriptor+0x18]` between them:

    8004bd28  addic r7,r11,0x000E / sth r8,0x0004(r11) / stw r7,0x18(r6)
    8004bd34  li r7,0x18 / sth r7,0x0000(r11) / sth r8,0x0002(r11)
    8004bd48  stw r10,0x18(r6)                    ; cursor = r11 + 0x10
    8004bd54..8004bd74  sth lo16(r5),6 / sth 0x27,0x0E / sth r5,8 / sth lo16(r26),0x0A / sth r26,0x0C
    8004bd7c..8004bdd0  a 0x1F record from `lha 0x900(r7)`, `lha 0x100(r7)`, `lha 0x800(r7)`,
                       `lha 0x000(r7)` with `r7 = [r2+0x38]` (0x800C8420)
    8004bdd4..8004bdf8  for `r22 >= 6`, three `0x5000` halves and three `r30` halves, then `0x0026`
    8004bdfc  sth 0x56,0 / sth r8,2 / sth 0x3F,4 / r7 += 6      ; the `0056 xxxx 003F` tail
    8004be10  bl 0x80051EB4                                    ; the other branch, `r22 > 6`

`[r2+0x38]` is a table of `lha` pairs (`[+0x000] = 0`, `[+0x100] = 6393`, `[+0x800] = 32767`,
`[+0x900] = 32138` at the dump), and `[r2+0x604]` = `0x8017F0E8` holds six per-slot values
(`0x0000085E`, `0x085A`, `0x085D`, `0x085C`, `0x0859`, `0x0858`). The fields are therefore a real
transform over those tables, not constants.

### 46.1 What is ported

The `000B 0023` record - the only one of these whose layout is fully determined by the measured
bytes. Frame 1500 has exactly one, at `+0x0032`:

    +0x0032  000B 0023 7FFF 0000 7FFE 0192 EDFF 7EBA

The two halfwords after `0023` are `0x7FFF, 0x0000` in every measured frame (1200:
`7FFF 0000 7FBF 080C`, 1500: `7FFF 0000 7FFE 0192`, 1800 and 2400 likewise), and the last four are
the frame's light. `matrixRuns` finds the runs and `writeMatrixRecord` writes the four fixed
halfwords with the light supplied as input, so the check compares all sixteen bytes against the
machine - the first non-header, non-prologue list content the port reproduces.

### 46.2 What is not ported

The `0018` vertex records and the `001F`/`0026`/`0056` records. Their fields are the transform's
output: `r8`, `r5`, `r26`, `r29` are computed from `[r2+0x18]`, `[r2+0x1C]`, `[r2+0x20]` and the
`lha` tables above, and the `r22 > 6` branch leaves for `0x80051EB4` entirely. Frame 1500's first
`0018` (`0018 FFFC 0ABF FFFF FF42 FFFD 42BF 0006`) does not match the eight-halfword schedule the
inline branch writes (which ends in `0x0027`), so it comes from that other branch. Porting it means
porting the transform, and that has not been done - it is not claimed here.
## 47. The `0018` and `0026`/`0056` records, and what `0x80051EB4` is

### 47.1 `0x80051EB4` writes no list bytes

The `r22 > 6` branch calls it before it touches the cursor (`8004be10 bl 0x80051EB4`), and the
routine is the 2D chip's command dispatcher, not a list writer:

    80051ec8  cmp cr1,r3,0x01000100 / beq 0x800520E4
    80051ed0  cmp r3,0x01000000     / beq 0x80051FD8
    80051ed4  cmpi cr6,r3,0x0100    / beq cr6,0x80051F10
    80051f00  cmp cr1,r3,0x02000000 / beq 0x8005220C / beq cr1,0x800522D4
    80051f08  blr                   ; any other id: return, nothing written

Its handlers store `0x4211` and command words into `[r2+8]`'s target (`80051f28 stw r0,0x0000(r4)`,
`80051f40 stw r3,0x0004(r4)`), i.e. K037122 registers. `k037122Dispatch` ports the five-way
comparison; the handlers themselves are the 2D chip's, not the list's.

### 47.2 The `0018` record - corrected

§46 said the inline branch's schedule would show up in the list. It does not. That branch
(`0x8004BE54`-`0x8004BE88`) stores each coordinate twice:

    8004be54  rlwinm r11,r8,16,0x0000FFFF   ; lo16(r8)
    8004be60  sth    r8,0x0004(r6)
    8004be68  sth    r11,0x0002(r6)         ; the same value again

Frame 1500 has no record of that shape. Every `0018` in it carries six *distinct* values:

    +0x3408  0018 0004 0BF2 0000 005C 0002 BFD8 0027
    +0x3430  0018 0004 0BC1 0000 005C 0002 BFD8 0027
    ...      eleven of them, +0x3408 to +0x3598, eight halfwords each, ending in 0027

So the layout is taken from the machine's bytes: `0018`, six values, `0027`, sixteen bytes.
`vertexRuns` finds all eleven and `writeVertexRecord` reproduces each from the machine's six values;
the check compares all 176 bytes. Which code assigns those six fields is still open - it is not the
doubling branch, and saying which one it is would be a guess.

### 47.3 The `0026` + `0056` pair - as decoded

This one does match the instructions (`0x8004BE94`-`0x8004BEC4`), and it is the most common record
in the frame - 139 of them:

    0026  r30  r9  r30  r9  r30  r9       ; three sth r30 / sth r9 pairs
    0056  <tail>  003F                    ; 0x8004BEDC onward
    8004be9c  addic r10,r8,0x0014 / stw r10,0x0018(r7)   ; cursor += 0x14

`r9` is `0x4000`/`0x8000`/`0xC000` in the dump, `r30` the slot's constant (0, 1, 2), and the tail
varies (`00AF`, `00CB`, `00C4`, ...). `spanRuns` + `writeSpanRecord` reproduce all 139, 20 bytes
each.

### 47.4 What the check now compares

| record | count | bytes |
|---|---|---|
| object headers (`0003 0100 00C0 0100 00C0 · pair`) | 9 | 126 |
| `000C` object prologue | 1 | 16 |
| `000B 0023` matrix/colour | 1 | 16 |
| `0018` vertex | 11 | 176 |
| `0026` + `0056` + `003F` span | 139 | 2780 |
| **total** | | **3114** |

Every one is compared halfword for halfword against `probe102`'s frame-1500 dump. The varying fields
are supplied from the machine's own bytes, as with the object headers' EFCC pair; what the port
models and checks is the record structure, the fixed opcodes and the cursor arithmetic. The
transforms that compute the fields - `[r2+0x38]`'s `lha` tables, `[r2+0x604]`'s per-slot values, and
the `0x80051EB4` command ids - are documented but not yet synthesised.
## 48. The 143 `0026` windows, and where the span fields come from

### 48.1 All 143 are accounted for

Frame 1500 has 143 halfwords equal to `0x0026`. Of those, 140 are the head of a record and three are
values inside another record:

| shape | count | layout |
|---|---|---|
| A | 139 | `0026 r30 r9 r30 r9 r30 r9 0056 <tail> 003F` |
| C | 1 (`+0x0114`) | `0026 0000 8000 0000 8000 0000 8000 0037 0000 0000` |
| in-record | 3 (`+0x266A`, `+0x2906`, `+0x32B6`) | the `0026` written at `+0x0E` of a `001F` record, so the window starts inside it |

Shape C is the terminator form: `0x0037 0000 0000` sits where `0056 <tail> 003F` sits in shape A, the
same `0x14` bytes. The check asserts `143 = 139 + 1 + 3` and compares both shapes.

### 48.2 The fields, and what the evidence says about them

`probe103` dumped the six object records at frame 1500, the same frame the list fixture is from:

    rec0 00000007 00000000 00000003 00000000 00000012 ... 00000042 00000000
    rec1 00000007 00000000 00000003 00000000 00000012 ... 00000041 00000000
    rec2 00000007 00000004 00000003 00000000 00000012 ... 00000037 00000000
    rec3 00000007 00000020 00000003 00000000 00000012 ... 00000040 00000000
    rec4 00000007 00000004 00000003 00000000 00000012 ... 00000042 00000000
    rec5 00000007 00000000 00000003 00000000 00000012 ... 0000003F 00000000

(`+0x08` is the dispatch index the table reads - 3 in every slot here, i.e. the `0x8004EAEC`
copy, not a list writer; `+0x28` is the counter the loop increments.)

Against the list's 139 shape-A records:

- `r30` takes only `0x0001` and `0x0002` (72 and 67 times).
- `r9` takes `0x0000`, `0x4000`, `0x8000`, `0xC000` mostly, plus `0x5000`, `0x6000`, `0x7000` -
  i.e. multiples of `0x1000`.
- the tail takes `0x00AE`..`0x00CB`, 29 distinct values, `0x00CB` (29) and `0x00AF` (25) most often.

None of those values appears in the record dump: the record's non-zero fields are `0x07` (`+0x00`),
`0x04`/`0x20` (`+0x04`), `0x03` (`+0x08`), `0x12` (`+0x10`) and the counters `0x37`..`0x42`
(`+0x28`). `0x04`/`0x20` do not scale to `0x4000`/`0x8000`, and the counters do not map to the
tails. The set that does look structured - `r9` as a multiple of `0x1000` - has seven values, so a
two-bit field would not explain it either.

**So the three fields stay inputs.** What the port computes is the record's structure: the opcode,
the six halfword positions, the `0056`/`003F` or `0037` follower and the `0x14` cursor step. What it
takes from the machine is `r30`, `r9` and the tail, and the transform that produces them is upstream
of this routine (`r30` is zeroed at `0x8004BCC4` in this body, so the `1`/`2` in the list come from
a caller), not in the instructions shown here. Guessing a formula that happens to fit 139 samples
would be worse than saying this: the check would pass while the port stayed wrong.
## 49. The emitter that actually writes the `0026` records

The spans do not come from `0x8004BBE8` at all: `r30` is zeroed there (`8004bcc4 li r30,0`) and its
`0026` is written at `+0x0E` of a `001F` record. The records in frame 1500 come from a second
routine in the `0x8004B3xx` body, and its instructions name every field:

    8004b4bc  li   r22,0x26 / lwz r7,0x18(r8)      ; opcode and cursor
    8004b4c4  addic r25,r31,-0x4000                ; r31 = 0x00010000 (8004b490), so r25 = 0xC000
    8004b4c8  li   r24,0x56                        ; the follower opcode
    8004b4cc..8004b4e4  sth r22 / r16 / r25 / r16 / r25 / r16 / r25 / r24
    8004b4ec  lbz   r6,0x0040(r29)                 ; the object record's byte, r29 = r1 + index*10
    8004b4f4  lbzx  r6,r23,r6                      ; through the byte table r23
    8004b500..8004b50c  extsb / *8 / *7 / *6 / lhax r6,r27,r6   ; tail = table[r27 + b*6]
    8004b514  sth   r6,0x0010(r7)                  ; +0x10 = the tail
    8004b51c  sth   r18,0x0012(r7)                 ; +0x12 = 0x3F in every one measured

So the record is `0026 r16 r25` ×3, `0056 <tail> 003F`, cursor `+0x16`, where:

- **`r9` = `0x10000 - k`.** `r31` is `0x00010000` and the emitter subtracts a constant: `0xC000` here,
  and `0x8000`/`0x4000`/`0x0000` in the list are the same subtraction with `0x8000`/`0xC000`/`0x10000`.
  The 8 records with `0x5000`/`0x6000`/`0x7000` are `0xB000`/`0xA000`/`0x9000`. The check now
  validates that relation on every record instead of accepting `r9` blindly.
- **the tail** is a table lookup: `lhax r27 + b*6`, `b` the object record's `+0x40` byte through the
  `r23` byte table. `spanTail` ports the lookup.
- **`r16`** (the fixture's `r30`) is the slot's value, set above this function.

### 49.1 What is still an input, and why

`r16` and `b`. Both are built on the stack frame above (`r29 = r1 + index*10`, fields at
`+0x40`/`+0x42`/`+0x44`/`+0x46`), and `probe103`'s object-table dump does not contain them: the six
records there hold `+0x40`-less layouts (`0x07`, `0x04`/`0x20`, `0x03`, `0x12`, counters `0x37`-
`0x42`). Computing them means porting the loop that builds that stack frame, which is the next
routine up and is not in this change.
## 50. The loop above the span emitter, and why `r16`/`+0x40` are not computed yet

The emitter at `0x8004B4BC` sits inside a 42-iteration loop, not a stack-frame initialiser:

    8004b220  (loop head)
    8004b224  lbz   r7,0x000A(r30)        ; r30 walks a table, field +0x0A per entry
    8004b228  addic r25,r25,0x000A        ; ... 0x0A bytes per entry
    8004b22c  lbzx  r8,r23,r7             ; through the byte table r23
    8004b230  lbz   r7,0x0016(r15)        ; and a state struct at r15
    8004b268..8004b2f4  sth 0x19 / 0x26 records off the cursor,
                        from `lha 0x0C/0x0E/0x10(r30)` and `lha 0x0C/0x0E(r15)`
    8004b340  bl    0x80051EB4            ; the 2D chip command, once per iteration
    8004b354  sth   r26,0x0000(r8)        ; and another record after it
    8004b414  addic r21,r21,0x0001 / cmpi r21,0x2A / blt 0x8004B220
    8004b420  lbz   r8,0x0017(r15)        ; the saved index
    8004b438  rlwinm r7,r8,3,0xF8 / addc x2   ; r29 = r1 + index*10
    8004b454  lha   r8,0x0042(r29) / +0x14    ; the vertex it writes next
    8004b4ec  lbz   r6,0x0040(r29)            ; the byte the tail lookup uses

So the two values the span record still takes from the fixture come from:

- **`r16`**: the slot value, accumulated in the loop from `r30`'s table entries and `r15`'s struct.
- **the `+0x40` byte**: `lbz r6,0x0040(r29)` where `r29 = r1 + index*10`, `index = lbz 0x17(r15)`.

Both are per-object scene data: `r30` is a 0x0A-stride table of 42 entries, `r15` a state struct
with `+0x08`, `+0x0C`, `+0x0E`, `+0x16`, `+0x17` all live. Porting the loop means modelling both, and
neither is in `probe103`'s object-table dump (which shows `0x07`, `0x04`/`0x20`, `0x03`, `0x12` and
the counters - no 42-entry table, no `+0x16`/`+0x17` fields).

**Not ported, and the checks say so.** `verify-frame`, `verify-console` and `compare-frame` stay
green because the span records are still validated against the machine's bytes and the `r9`
arithmetic, with `r16` and the `+0x40` byte declared as inputs in §49. The next step is a probe that
captures `r15` and `r30` at `0x8004B4EC` (a breakpoint, or a tap on the loop's first store) and dumps
the 42-entry table, after which the loop can be ported the way `0x8004BBE8`'s prologue was.
## 51. Headless captures tried against the Lua debugger (all failed, with measured reasons)

The 0.289 binary here does have the debugger compiled in, and the Lua bindings are live under
`-debug -debugger none`. What each route produced:

| Route | Measurement |
|---|---|
| `cpu.debug` method probe (probe106) | `bpset`, `bpclear`, `go`, `step`, `bplist`, `bpenable` all present; `bp_set`, `command`, `execution_state`, `console_open` absent. `bpset(0x8004b4ec, …, "{…}")` returned breakpoint `1` |
| Breakpoint with a `logerror`+`save`+`g` action (probe106) | The frame counter and the write counters froze at frame 600 (7400: 20,504 writes, 7d00: 396,856, unchanged at 1200 and 1500) - the breakpoint halted the CPU and the action produced no output and no file |
| Same action on a boot address (probe109) | `bpset` returned 1 and 2, frames ran to 900, no `logerror` output in `error.log` or stdout. Uninformative: `0x80002D50` only executes during boot, before frame 40 |
| Breakpoint on the live PC (probe110) | The `frames == 40` branch died before its `print`: `cpu.state["pc"]` throws in a frame notifier (it works inside a write-tap callback, probe107). So no breakpoint was set and "no SELF logged" says nothing |
| Write taps, 0x7400 window (probe107) | 144 writes total, all from `pc=80002D50` at boot, addresses `74000000`/`74000054`. The K037122 list traffic never appears |
| Write taps, 0x7800 window | 0 writes - the CG RAM writes are invisible to program-space taps, so taps cannot reach the list path |

Two facts are solid and worth keeping: **`cpu.debug:bpset` works headless and does halt the CPU**, and
**`cpu.state` is only readable from a CPU-context callback (a tap), not from a frame notifier** - the
second is why probe105 and probe110 both silently compared against zero.

The remaining unexplained gap is whether a breakpoint *action* runs under `-debugger none`: probe106
halted with an action installed and saw nothing, while probe108/109 (same action string) let execution
continue. A capture still needs either a console (`-debugger windows`, interactive) or a tap on a
window the list actually writes through - neither of which this build offers headlessly.

Consequence: `r16` and the `+0x40` byte stay declared inputs in §49/§50. Nothing in `port/src` changed,
and `verify-frame` / `verify-console` / `compare-frame` remain green.
## 52. The `imgui` debugger, tested: breakpoint actions do not execute there either

§51 left one lever untried, `-debugger imgui`, and one question open: whether a breakpoint *action*
runs at all in this build. Both are now settled, with two probes.

| Run | Flags | Measurement |
|---|---|---|
| probe111, no video target | `-video none -nowindow -debug -debugger imgui` | Refused at startup: `Fatal error: Error: ImGui debugger requires the BGFX renderer.` (exit 127). No Lua ran |
| probe111, BGFX | `-video bgfx -window -debug -debugger imgui` | `bpset` returned `1`, `bplist` ran, but the frame notifier never reached frame 300 and `-seconds_to_run 20` never elapsed (the shell timed out at 240 s): under `-debug` the imgui debugger starts stopped, and a stopped machine does not advance emulated time |
| probe112, BGFX, explicit resume | as above plus `cpu.debug:go()` | Two breakpoints installed (boot `0x80002D50` = `1`, loop `0x8004B4EC` = `2`), `go()` returned without error, frames advanced 100 → 200 and then stopped. No `dumps/boot-test.bin`, no `dumps/loop-table.bin`, no `dumps/loop-frame.bin`, no `CAP112` line in `error.log` or stdout; the run hung until killed (exit 124) because the action's trailing `g` never ran either |

The boot breakpoint is the decisive one: `0x80002D50` executes ~144 times during boot (probe107), so a
hit within the first second was guaranteed, and its action was a three-part proof (`logerror`, `save`,
`g`). The machine stopped at it and nothing happened - no log line, no file, no resume. So breakpoint
actions are not executed by the debugger core; they are console commands, and only the console runs
them. `imgui` adds a UI over the same stopped emulation, not an executor.

**Consequence.** There is no headless capture route in this build. The registers at `0x8004B4EC` need
one interactive break: `./mame.exe thrilldgkk -debug -debugger windows -seconds_to_run 600`, then
`bpset 0x8004b4ec`, `go`, and the `print`/`save` lines in `tools/mame0289/debug-capture.md`. `r16` and
the `+0x40` byte stay declared inputs in §49/§50 until that happens; `port/src` is unchanged and
`verify-frame`, `verify-console` and `compare-frame` remain green.
## 53. `spanTail` is exercised by frame 1500's own records

`spanTail` was ported but unvalidated: the table pointer and the per-record `+0x40` byte are stack
values the capture never had, so nothing called it. The frame-1500 dump settles that without another
MAME run, because the 139 shape-A records carry the tails the machine's own `lhax r6,r27,r6` produced
(`0x8004B4EC`-`0x8004B50C`, `r6 = byte * 6`): 13 distinct values, `0x00AF`-`0x00CB`, every one with
bit 15 clear.

`verify-frame` §12 now drives the ported function from those records:

- each distinct tail, stored big-endian at its own `byte * 6` slot, must read back as the halfword
  `sth` keeps (`& 0xffff`), not as the extended integer;
- all 256 slots are filled before any is read, so a stride shorter than 6 would overwrite a neighbour;
- every one of the 139 records is rebuilt from its own lookup result and compared with the dump's
  20 bytes, so the lookup feeds the record rather than the fixture feeding the tail field.

Reported as `tail=true(13 tails/139 records, sign=semantics)`. `content=3134 bytes` is unchanged: the
tail check re-verifies bytes the span comparison already counted, it does not add new ones.

**Sensitivity.** A throwaway harness (not part of the check) ran the same logic against three broken
lookups: stride 5 and byte order swapped fail the slot sweep, and dropping the sign extension fails
the `extsh` assertion while still passing the sweep - so the sign check is load-bearing, not decoration.

**Limits.** The table is reconstructed from the dump's tails, so this validates the lookup's address
arithmetic, read width and store width, not the contents of the game's table. The negative branch is
not measured - no frame-1500 tail has bit 15 set - and is asserted from the disassembly, labelled
`sign=semantics`. `r16` and the `+0x40` byte remain inputs (§49-§52); the interactive capture is still
what would remove them.
## 54. Frame 1800 as a second fixture: `r9` steps by `0x1000`, and `0037` carries data

probe102 dumped two frames in the same run, and only the first became a fixture. The `f=1800
FULL(368E)` line in `tools/mame0289/run102.log` is now `tools/fixtures/list-1800.txt` - 6983
halfwords, 0x368E bytes - and `verify-frame` §12 runs one `recordReport(halfwords)` over both, so the
`r9` relation, the 20 bytes of each record, the `0026` window accounting and the `spanTail` lookup are
all checked twice.

Measured per frame (all counted in the check, not assumed): frame 1500 has 143 windows = 139 shape A +
1 shape C + 3 that start mid-record; frame 1800 has 153 = 143 + 9 + 1.

**Finding 1 - the coarse `r9` formula was never the rule.** `spanR9(index)` reproduces `0xC000`,
`0x8000`, `0x4000`, `0x0000` (`k = 0x4000` steps). Frame 1500 already carries `0x7000`, `0x6000`,
`0x5000` (`k = 0x9000`, `0xA000`, `0xB000`), and the old check passed them because its fallback
accepted any `k` whose top bits fell in 1..4 - the strict comparison was dead code for a quarter of the
records. Frame 1800 fills in `k = 0x1000, 0x2000, 0x3000, 0x5000 .. 0xF000`. The check now enforces the
invariant both frames satisfy - `r9 % 0x1000 === 0` - and still asserts `spanR9` where it applies
(`k % 0x4000 === 0`: 132/140 records at frame 1500, 133/152 at frame 1800). How the emitter derives
`r31` per record is still uncaptured, and `spanR9`'s doc comment now says so instead of claiming the
four values are the whole set.

**Finding 2 - shape C is not a fixed `0037 0000 0000` terminator.** Frame 1500's single C record has
`0000 0000`; frame 1800's nine carry `FF00 0000` and `FFC0 C0C0`, so 8 of the 9 could not be
reproduced by the hardcoded pair. `spanRuns` now returns them as `after: [w0, w1]` and
`writeSpanRecord` writes that input, the same treatment the tail gets in shape A.

**Tail.** The lookup is now driven from both frames: 13 distinct tails (`0x00AF`-`0x00CB`) and
139 records at 1500, 20 distinct (`0x00B1`-`0x00CE`) and 143 records at 1800, all reproduced. Neither
frame contains a tail with bit 15 set, so `extsh`'s negative branch is still asserted from the
disassembly and printed as `sign=semantics`, not measured.

`content=3134 bytes` still counts frame 1500's list; the 1800 records are compared but not added to
that total, so the number keeps meaning what it meant in §53.

Shape C's pair is now required rather than defaulted: `writeSpanRecord` throws a `TypeError` when `run.after` is not a two-halfword array, so a missing input cannot quietly write the `0000 0000` that frame 1500 alone would have accepted, and the check asserts that throw (`afterRequired`, folded into `records=true`).

Checks after the change: `verify-frame` exit 0 (`FRAME PATH MATCH`, `spans=true` both frames,
`tail=true` both), `verify-console` exit 0, `compare-frame` exit 0.

## 55. Where the `0037` operand pair comes from (frames 1500 and 1800 together)

§54 left the pair as `after: [w0, w1]`, a declared input on a "shape C" span. Both frames say that
model is wrong twice over: `0037 <w0> <w1>` is not a span terminator, and its operands do not come
from the `spanTail` table.

**What the frames say about the record.** A span record is a header plus up to two commands, and the
fixture bytes decide which:

    0026 <r30> <r9> ×3        header, 7 halfwords (0x0E bytes)
    0037 <w0> <w1>            3-halfword command
    0056 <tail> 003F          3-halfword fill

- Frame 1500: 139 `header + fill` records (0x14), plus one `header + 0037 0000 0000` with no fill at
  `+0x0114` (the same record frame 1800 carries at the same offset).
- Frame 1800: 143 `header + fill`, the same no-fill record, and eight
  `header + 0037 <pair> + fill` records (0x1A bytes).

So the eight are ordinary span records with an extra command inserted between header and fill: they
still write `0056 <tail> 003F`. The old shape-C read took the pair as the record's last two halfwords
and therefore dropped the tail; `writeSpanRecord` now writes header, command, fill from `spanRuns`'s
`{ command, tail, bytes }` and the check compares the full 0x0E/0x14/0x1A against the fixture bytes.

**The tail lookup is shared, and still runs.** All 151 filled records in frame 1800 - the 143 plain
ones and the eight with a command - carry a tail, and those tails (23 distinct, `0x00B1`-`0x00CE`
plus the prologue's `0x0E42`) come from the same `+0x40` byte -> `byte*6` -> `[r2+0x5D8]` lookup at
`0x8004B4EC`. The ported `spanTail` is now driven over 151 records instead of 143.

**The pair is not in that table.** A 6-byte table entry cannot supply both the tail and the pair: the
same tail appears with different pairs. Frame 1800's tail `0x00B5` occurs with `FF00 0000` (object at
`+0x3466`) and with `FFC0 C0C0` (`+0x31FC`), so the pair is not a field of the entry the tail comes
from. The pair's halfwords also lie outside the table's value range (`0x00AF`-`0x00CE`): `FF00`,
`FFC0` and `C0C0` never occur as an A tail.

**It is not a function of anything the record carries either.** Five of the eight command records have
a plain record in the same frame with the same `(r30, r9, tail)` and no command (`+0x320E`/`+0x323C`,
`+0x344A`/`+0x3304`, `+0x3478`/`+0x323C`, `+0x34F6`/`+0x3304`, `+0x3552`/`+0x3304`). Same header
fields, same tail, with and without the command - so the pair is caller state, not list content. The
check asserts at least one such twin exists (`twins=5`).

**What is measured about the pair, and what is not.** Every command in either frame is one of three
words: `00000000` (the no-fill record, and the prologue blocks), `FF000000`, `FFC0C0C0`. In frame
1800 the eight are `FF000000, FFC0C0C0, FF000000, FFC0C0C0, FF000000, FFC0C0C0, FF000000, FFC0C0C0`
in list order - a strict alternation. Two rules fit all eight: that alternation, and a threshold on
the object's fifth vertex value (156, 117, 68, 51 against -40, 5, 2, 2). Eight samples cannot separate
them, so neither is adopted: the check asserts only the closed set of three measured words.

**Where it is not stored.** Two probes looked for the operands in main RAM at frame 1800 instead of
guessing:

| probe | measurement |
|---|---|
| `probe113` | word scan `0x80240000`-`0x80280000` and `0x80080000`-`0x800C0000`: `0xFFC0C0C0` 0 hits, `0x00C0C0C0` 0 hits, `0xFF000000` 31 hits, all inside the queue/transform buffer at `0x80250468`-`0x8025125c` (`run113.log`) |
| `probe114` | the same range by halfword: `FFC0` 3, `C0C0` 3, `FF00` 324, plus the halfword dump of `0x80250400`-`0x80250500` (`run114.log`) |

No stored `FFC0C0C0` anywhere in the object side means the pair is not copied out of a table the game
keeps: it is computed in registers while the record is built, which is why no frame dump can yield it.
The pair therefore stays an input like `r16` and the `+0x40` byte, but it is now the operand pair of a
named command (`run.command`), required whenever the record carries one, with the measured closed set
checked on both frames.

Checks after the change: `verify-frame` exit 0 - `spans=true(fill139/cmd1 of 143)` for frame 1500,
`spans1800=true(fill151/cmd9 of 153, pair=true twins=5)` for frame 1800, `tail=true(13 tails/139)`,
`tail1800=true(23 tails/151)`, `records=true`; `verify-console` exit 0; `compare-frame` exit 0.

## 56. Frames 2100 and 2400: the alternation survives, the vertex-value threshold does not

§55 ended with two rules fitting frame 1800's eight `0037` operands equally well - strict `FF000000` /
`FFC0C0C0` alternation, or a threshold on the object's fifth vertex value - and eight samples could not
separate them. `probe115` captures the frames that can: 2100 and 2400, in `probe102`'s exact format and
with `listLength()` unchanged. Forty seconds was not enough (that run stops just after the `f=2100`
sample), so the probe uses `-seconds_to_run 55`. Measurements are in `tools/mame0289/run115.log`.

The two dumps are now fixtures: `tools/fixtures/list-2100.txt` (0x1AB2 bytes, 3417 halfwords) and
`list-2400.txt` (0x24CA, 4709). `verify-frame` §12 runs one `recordReport(halfwords)` over all four
frames, with the per-frame counts below as expected values, so a wrong count is a failed check:

| frame | bytes | `0026` windows | of them mid-record | filled records | `0037` commands | distinct tails |
|---|---|---|---|---|---|---|
| 1500 | 36DE | 143 | 3 | 139 | 1 | 13 |
| 1800 | 368E | 153 | 1 | 151 | 9 | 23 |
| 2100 | 1AB2 | 20 | 1 | 18 | 9 | 12 |
| 2400 | 24CA | 15 | 0 | 14 | 1 | 9 |

No new record shape: 2100's and 2400's filled records are the same `0x14` bytes, the command records
the same `0x1A`, and every tail goes through the same `+0x40` byte -> `byte*6` -> `[r2+0x5D8]` lookup.

**Raw `0037` halfwords are not the command count.** Frame 2100 holds 42 of them and frame 2400 21, but
only 9 and 1 start a span command. Objects also carry a standalone `0037 0000 0000` between their
`003A` records (`+0x0C3A`-`+0x0D3E` at 2100), and two further sites are not span commands either:
`+0x1058` with `FFFFFFF4` and `+0x114E` with `C0FFFFFF`. The closed set of span-command operands is
therefore still `{00000000, FF000000, FFC0C0C0}` - measured now on 20 commands across four frames,
16 of them non-zero.

**A second site for the pair.** `0037 <pair>` also appears after an object's `003E` block and before
its `0018` vertex record: at 2100 `+0x168C` with `FF000000`, at 2400 `+0x2174` with `FFC0C0C0`. The 20
halfwords in front of both sites are the same object block (`0040 0000 0100` twice, `0007 00FF 00FF`,
`003A 0C00 6015`, `003A 0C58 6035`, `003E 0000 000B 003E 0000 511B`), so the pair is not fixed for an
object either. The check asserts the identical block and the differing pairs (`leader=FF000000/FFC0C0C0`).

**Rule 1 (strict alternation) survives as an observation, not as a rule.** Frame 2100's eight commands
run `FFC0C0C0, FF000000, FFC0C0C0, FF000000, FFC0C0C0, FF000000, FFC0C0C0, FF000000` and frame
1800's run `FF000000, FFC0C0C0, ...`: seven transitions each, no two neighbours equal. But the two
frames start with *different* pairs after the same single prologue command, so position in the list
does not determine the value - alternation describes the order, it does not produce it.

**Rule 2 (threshold on the object's fifth vertex value) is refuted.** The field is the fifth halfword
of the `0018` record emitted just before each `0026` header - `0x009C, 0x0075, 0x0044, 0x0033` (156,
117, 68, 51) against `0xFFD8, 0x0005, 0x0002, 0x0002` (-40, 5, 2, 2) at frame 1800. Frame 2100's eight:

| record | pair | vertex (5th `0018` halfword) |
|---|---|---|
| `+0x16A4` | `FFC0C0C0` | `0x2CAE` 11438 |
| `+0x1722` | `FF000000` | `0x2C7C` 11388 |
| `+0x17C8` | `FFC0C0C0` | `0x2C57` 11351 |
| `+0x17F6` | `FF000000` | `0x2CAE` 11438 |
| `+0x184C` | `FFC0C0C0` | `0x2C4A` 11338 |
| `+0x187A` | `FF000000` | `0x2CD1` 11473 |
| `+0x1920` | `FFC0C0C0` | `0x2C2C` 11308 |
| `+0x194E` | `FF000000` | `0x2D05` 11525 |

All eight are far above the 51 that separated frame 1800's positives, yet four are `FFC0C0C0`; and
`0x2CAE` appears with both pairs (`+0x16A4` and `+0x17F6`). No threshold on that field can satisfy both
frames. The check computes it rather than asserting prose: the threshold fits frame 1800 alone (max
`FFC0C0C0` value 5 < min `FF000000` value 51, which is why eight samples looked conclusive) and does not
fit 1800 + 2100 (max `FFC0C0C0` 11438 > min `FF000000` 51).

**What this settles.** The pair stays a required input on `spanRuns`'s `command`, and the search narrows
to per-emission caller state: not a field of the record (§55 twins), not the `spanTail` table (§55), not
the object's block or its fifth vertex value (§56). The choosing flag is still in the object pass
(`0x8004B220`, emitter `0x8004B4BC`), which is still unported (§50).

Checks after the change: `verify-frame` exit 0 - `spans2100=true(fill18/cmd9 of 20+1, pair=true)`,
`spans2400=true(fill14/cmd1 of 15+0, pair=true)`, `tail2100=true(12 tails/18 records)`,
`tail2400=true(9 tails/14 records)`, `pairRule=true(alt1800=true alt2100=true phase=FF000000/FFC0C0C0
threshold1800=true both=false leader=FF000000/FFC0C0C0)`, `records=true`, `FRAME PATH MATCH`;
`verify-console` exit 0 (`MATCH`); `compare-frame` exit 0 (0 differing pixels).

## 57. The segment pass: the `0037` operand is `table + 24-bit offset`, with a one-entry cache

§56 ended on a near miss: the pass it named (`0x8004AF54`, loop `0x8004B220`, emitter `0x8004B4BC`)
is real, and it is not the writer of the fixtures' records. Reading the emitters out of
`dumps/ram.bin` rather than out of the frames settles it, and the four frames then confirm the
layout to the halfword.

**A fingerprint first.** Every `0026` header needs six stores to `+0x02..+0x0C` of one base
register with two alternating source registers. A whole-image scan for that pattern (22-instruction
window, any store order) finds six sites: `0x8004B2E4` (r9/r7, the 42-slot loop), `0x8004B4CC`
(r16/r25), `0x8004B584` (r16/r25), `0x8004BEA8` (r30/r9), `0x8004B450` (an `0018` record) and
`0x80087068` (r4/r0, `li r31,0x26` at `0x80086F74`). In `0x8004AF54` both operands are constants -
`li r16,0` at `0x8004AF94`, and `addic r25,r31,-0x4000` from `li r31,0x10000` at `0x8004B490` /
`0x8004B4C4` - so that emitter's header is always `0026 0000 C000 0000 C000 0000 C000`. Three of
the 322 fixture blocks carry `0000 C000`; the pass cannot be their source.

**The real emitter.** `0x80086F7C` is a 105-iteration loop (`cmpi cr1,r20,0x0069`) over the segment
table at `[r2+0x484]`, stride 0x28, indexed through `[r2+0x488]`. Per active segment
(`lbz 0x1E(r6) == 1`, squared distance `< 0x30D40`) it writes `000C` (`0x80086FF8`), an `0018`
vertex built from `lwz 0x2C/0x30/0x34(r6)` and closed by `0027` (`0x80087044`..`0x80087038`), a
`0026` header of three identical pairs from `lwz 0x28(r6)` (`0x80087020`; stores
`0x80087054`..`0x80087070`), then calls one of three command writers, then writes `000D`
(`0x800870AC`).

**The `0037` operands.** `0x800123DC`, `0x80012464` and `0x800124F4` share one arithmetic:

    800123e4  rlwinm r5,r5,2,0x7C          ; (arg5 & 0x1F) * 4
    800123ec  lwzx   r0,r4,r5              ; table90[arg5 & 0x1F]
    800123f4  addc   r0,r0,r6              ; + (arg4 & 0x00FFFFFF)
    800123f0  lwz    r5,0x0400(r7)         ; the one-entry cache at [r2+0x3C]+0x400
    800123fc  cmpl   r5,r0
    80012410  beq    0x80012430            ; equal -> skip all three stores
    80012424  sth    r7(0x37),0x0000(r4)
    80012428  sth    r0,0x0002(r4)         ; high halfword (rlwinm r0,r0,16,0xFFFF at 80012420)
    80012418  sth    r0,0x0004(r4)         ; low halfword
    8001242c  addic  r4,r4,0x0006

So the pair is one 32-bit value `v`, written high half then low half, and it is written **only when
`v` differs from the value already emitted**. That is what §56 saw as "strict alternation": the
cache, not a rule about position in the list. Ported as `spanCommandValue`, `spanCommandCache` and
`spanCommand`.

**The fill's tail is a different chain.** `lhzx r0,r8,r3` with `r3 = (arg3 & 0xF) << 1`
(`0x80012438`): an unsigned 16-bit read at stride 2 from `[r2+0xA4]` (`[r2+0x94]` in `0x80012464`,
which masks to eight entries), indexed by the segment's low four bits. `spanTail`'s `+0x40` byte ->
`byte * 6` chain belongs to the `0x8004AF54` pass and to none of these records. Ported as
`spanTail16`.

**The block, measured on all four frames:**

| part | bytes | 1500 | 1800 | 2100 | 2400 |
|---|---|---|---|---|---|
| `000C` | 2 | 139 | 151 | 18 | 14 |
| `0018 <x y z>` | 14 | 139 | 151 | 18 | 14 |
| `0021 <u v w>` - else a bare `0027` | 14 | 128 | 128 | 0 | 0 |
| `0026 <t> x3` | 14 | 139 | 151 | 18 | 14 |
| `0037 <p>` | 6 | 0 | 8 | 8 | 0 |
| `0056 <tail> 003F` | 6 | 139 | 151 | 18 | 14 |
| `000D` | 2 | 139 | 151 | 18 | 14 |

0x28 bytes without the texture record, 0x34 with it, 0x2E and 0x3A with the command - exactly the
four strides the dumps show. `verify-frame` §13 rebuilds all 322 blocks from their own fields
(16,048 bytes) and compares them halfword for halfword, so a block model that is one halfword out
fails the frame's own length (`0x1AB2` at 2100 is 18 blocks of 0x34 and 0x3A and nothing else).

**What stopped being an input, and what did not.**

| value | §56 state | now |
|---|---|---|
| the `0026` operand | `r30` and `r9`, two free fields | one 32-bit value (`lwz 0x28(r6)`), split by `spanOperands` |
| the `0037` pair | a free 2-halfword constant | `spanCommand(base, offset24, cache)` = `table90[field & 0x1F] + (offset & 0xFFFFFF)`, suppressed when unchanged |
| the fill's tail | a free halfword | `spanTail16(table, field)`: unsigned 16-bit, stride 2, index the segment's low four bits |

Measured on the four frames: every one of the 16 non-zero commands has high byte `0xFF` and
decomposes as `0xFF000000 + off24` with `off24` in `{0x000000, 0xC0C0C0}` (`baseOk`), and no two
adjacent command values are equal in any frame (`neighboursDiffer`) - which the cache requires and
which §56 had recorded only as an unexplained pattern.

**The 42-slot pass is ported too**, because it is the code §50 named. `objectSlotTable` is
`0x8004AF94`-`0x8004B02C`: 42 entries of stride 0x0A at `r1 + 0x40`, word index
`(lha 0x10(r15) + i*0x0FFF/42) * 2`, two tables at `[r2+0x38]` and `+0x800`, divides by 42 and by 3
as the magic-multiply sequences `0x30C30C31` / `0x55555556`, each field signed 16-bit because every
one is stored with `sth` and read with `lha`. `objectSlotByte` is the `+0x00` byte each entry holds
its own index in (`0x8004B010`), which is what `lbz 0x40(r29)` reads back, so the "+0x40 byte" is
the slot's index. `objectSlotHeader` is the pair of constants `r16`/`r25`. Only the shape of that
walk is checkable - a synthetic table drives it - because nothing captured `r15` or the two tables
(§51, §52), and `verify-frame` says so by checking the two magic divides against exact truncation
instead of against a dump.

**Still unported, named:** the six vertex and six texture halfwords are the frame's own. Their
sources are the projection results the segment carries at `0x2C/0x30/0x34(r6)` and whatever writes
the `0021` record - which is not this loop (the only three `li ...,0x21` sites in the image are
`0x80051750`, `0x8005ABB0`, `0x8005D9E0`). That is why the ported block writer reproduces positions
and widths, not those twelve numbers.

Checks after the change: `verify-frame` exit 0, `FRAME PATH MATCH` -
`segment blocks: 1500=139(tex128/cmd0) 1800=151(tex128/cmd8) 2100=18(tex0/cmd8) 2400=14(tex0/cmd0)
rebuilt=16048 bytes offsets=0x0/0xc0c0c0 baseOk=true neighboursDiffer=true cache=true
tail16=true(24 tails) stride=true slot=true magic=true slotHeader=0/0xc000
slotConstantBlocks=0/1/0/2 segment=true`; `verify-console` exit 0 (`MATCH`); `compare-frame` exit 0
(0 differing pixels, 3688 lit pixels both).

## 58. The twelve halfwords: three segment fields and three Q15 (sin, cos) pairs

§57 stopped at the twelve halfwords a block carries and called them the frame's own. They are not
opaque: six are a copy of three segment fields, six are angles through one table.

**The copy.** The span loop is the frame function at `0x80086E54` (prologue `0x80086E54`, calls
`0x800781C4` at `0x80086F38` and `0x80038884` at `0x80086F3C`, then the 105-iteration loop at
`0x80086F7C`). Its `0018` record is written from three `lw` loads with no arithmetic in between:

| operand | instruction | source |
|---|---|---|
| 0 | `0x80087000 sth r0,0x02(r4)`, `r0 = rlwinm(r8,16,0xFFFF)` at `0x80086FD0` | `x` high half |
| 1 | `0x8008702C sth r8,0x04(r4)` | `x` low half, `r8 = lw 0x2C(r6)` |
| 2 | `0x80087034 sth r8,0x06(r4)`, `r8 = rlwinm(r11,16,0xFFFF)` at `0x80087030` | `y` high half |
| 3 | `0x80087038 sth r11,0x08(r4)` | `y` low half, `r11 = lw 0x30(r6)` |
| 4 | `0x8008703C sth r9,0x0A(r4)`, `r9 = rlwinm(r7,16,0xFFFF)` at `0x80086FD4` | `z` high half |
| 5 | `0x80087014 sth r7,0x0C(r4)` | `z` low half, `r7 = lw 0x34(r6)` |

So the vertex is the segment record's `+0x2C/+0x30/+0x34`, split hi/lo with no scale, and ported as
`spanVertex(x, y, z)`.

**Who fills `+0x2C/+0x30/+0x34`.** The ring allocator at `0x80077EE0`-`0x800781A4`, three passes over
the lanes of the road:

- cursor `[r2+0x484][0]`, slot `base + cursor*0x28` (`rlwinm 2` / `addc` / `rlwinm 3` at
  `0x80077F20`-`0x80077F2C`), and a slot is skipped when `lbz 0x1E(slot)` is set
  (`0x80077F30`-`0x80077F40`) - so what it writes survives until the update pass releases it.
- `x (+0x2C) = mullw(lane, dx) + ox` (`0x80077F1C`, `0x80077F44`, `0x80077F48`),
  `z (+0x34) = mullw(lane, dz) + oz` (`0x80077F34`, `0x80077F50`, `0x80077F80`),
  `y (+0x30) = yBase + 0x23` (`addic r29,r7,0x0023` at `0x80077EE4`, stored at `0x80077F74`).
- fixed fields `+0x20 = 2`, `+0x22 = 4`, `+0x28 = 0x8000`, `+0x3C = 3`, `+0x1C/1D/1F = 0`
  (`0x80077F54`-`0x80077F7C`).
- the cursor advances and resets to 0 as soon as it would reach `0x0F` (`0x80077F8C`-`0x80077FAC`),
  so fifteen slots of 0x28 bytes are in use, not sixteen.

Ported as `segmentRingRecord`, `segmentRingCursor`, `segmentRingFree` and `SEGMENT_SLOT_COUNT`.

**Who moves them.** `0x800781C4`, called first by the frame function: `lbzu r0,0x28(r21)` over the
same 0x28-stride table (`cmpi r24,0x69` closes each case), the type byte `+0x20` selects one of nine
cases through `[r2+0x8BC] + (type-1)*4` (`0x80078224`-`0x80078240`, `bctr`). Cases 1 and 2, decoded in
full:

- `+0x0C += +0x18`, `+0x10 += +0x1C`, `+0x14 += +0x20` (`0x80078288`, `0x800782A0`, `0x800782B0`);
- `+0x10 = max(+0x10, sample)` - the height only ever rises to the sampled one
  (`0x8003BD24` returns it through the stack, `0x800782D0`-`0x800782DC`);
- `+0x08 = ((v << 14) & 0xFFFFC000) + 0x10000` (type 1, `0x80078268`-`0x80078270`) or
  `((v << 12) & 0xFFFFF000) + 0x7000` (type 2, `0x80078340`-`0x80078344`), with `v = +0x02`;
- counter `+0x02` clamps at 8 / `0x0F`, and the slot is released (`+0x1E = 0`, counter 0) when
  `v+1` is past 6 / `0x0C` and lands on a multiple of `0x20` / `0x08` (`0x800782EC`-`0x8007831C`).

Ported as `segmentUpdateStep`; the other seven cases return `null` rather than a guess.

**The `0021` record.** The helper at `0x8002FABC` - nine arguments, `x y z` in r3/r4/r5 and three
angles in r6/r7/r8 - writes:

    0x8002FB2C sth 0x0C,0x00   0x8002FB30 sth 0x18,0x02
    0x8002FB34 x.hi  0x8002FB38 x.lo  0x8002FB3C y.hi  0x8002FB40 y.lo  0x8002FB44 z.hi  0x8002FB48 z.lo
    0x8002FB28 li r0,0x21 ; 0x8002FB50 sth r0,0x10(r9)
    0x8002FB54 lha  r0,0x0800(r25)  -> 0x8002FB5C sth, first half of pair 1
    0x8002FB60 lhax r0,r22,r15      -> 0x8002FB68 sth, second half
    0x8002FB88 addic r9,r9,0x001E   (fifteen halfwords)

with `r22 = [r2+0x38]` (`0x8002FAF4`) and the three indices `angle*2` masked `0x1FFE`. So a `0021`
record is `000C 0018 <x y z> 0021 <a b a b a b>`, the six being two 16-bit reads 0x800 bytes apart at
the same offset, three times. Ported as `spanTexture`.

Measured on the four frames: **all 768 pairs** satisfy `a² + b² = 2^30` to within `2^16` (worst
65535) - a Q15 unit vector. Six arbitrary halfwords do not do that 768 times; this is what fixes the
record's meaning. Which read is sine and which cosine is naming, and the check tests the offset and
the order, not the naming.

**Correction to §57.** That section said the loop's texture record follows the vertex. It does not:
`0x80087040 sth r24,0x0E(r4)` writes `0027` unconditionally, `r24 = 0x27` from `0x80086F70`, and the
`0021` branch is not in this function at all. The textured blocks the four frames carry are the
`0x8002FABC` record (`000C 0018 <pos> 0021 <3 pairs>`, fifteen halfwords) followed by the span
record's `0026 ... 0056 <tail> 003F 000D`, which is why the block is 0x34/0x3A bytes when it carries
one and 0x28/0x2E when it does not.

**What is still not computable.** The arguments. `ox`, `oz` and `yBase` are `srawi(...,8)` of the
caller's lane struct (`0x80077EE0`-`0x80077EF8`), the three angles are the segment's own fields, and
the sine table is RAM at `[r2+0x38]` - a whole-image scan for a Q15 sine ramp finds nothing, because
it is built at run time. `dumps/ram.bin` is the program image, so none of those inputs is captured.
The port therefore derives the twelve halfwords from them and the check tests the derivation:

    span fields: derived=true(16048 bytes) texture=true(768/768 pairs, worst=65535)
                 table=true ring=true update=true field=true

`derived` rebuilds every block of all four frames from three numbers plus a texture triple and lands
on the same 16,048 bytes §57 produced; `table` pins the two reads' offsets and order; `ring` and
`update` pin the allocator and the integration arithmetic. What none of them does is produce the
frames' numbers from a capture - that needs a RAM dump of the segment table and `[r2+0x38]`, which no
probe has taken yet.

Checks after the change: `verify-frame` exit 0 (`FRAME PATH MATCH`, `segment=true field=true`),
`verify-console` exit 0 (`MATCH`), `compare-frame` exit 0 (0 differing pixels).

## 59. The probe: the segment table and the table pair at frame 1500

§58 left the twelve halfwords derived because `[r2+0x484]` and `[r2+0x38]` are RAM. Three probes now
dump them, and the dump reproduces part of the fixture from the game's own state.

**The probes.** All three use the harness in the README (`-video none -sound none -nowindow`,
`emu.register_frame_done`, reads through `sp:read_u32(a & 0x7FFFFFFF)`):

| probe | frames | dumps |
|---|---|---|
| `probe116.lua` | 1499, 1500, 1501 | `[r2+0x484]` + 0x1048, `[r2+0x488]` + 0x1A4, `[r2+0x38]` + 0x2000, `[r2+0x34]`'s struct, `[r2+0x2C]`'s |
| `probe117.lua` | 1440-1500, every frame | the same segment and order tables, the table pair and both structs on the last frame |
| `probe118.lua` | 1490-1620, every frame | the segment and order tables, to widen the search |

`parse116.py`, `align117.py` and `match118.py` turn the logs into `dumps/p116-*`, `p117-*`, `p118-*`
binaries; `order117.py` and `table117.py` do the alignments below.

Measured, frame 1500: `[r2+0x484] = 0x8026F724`, `[r2+0x488] = 0x802707AC`,
`[r2+0x38] = 0x800C8420`, `[r2+0x34] = 0x802514A4` whose first word is `0x03F54020` and whose `+8`
is `0x02BD4070` (the gate subtracts those two, `>>8`).

**The flag is the previous frame's.** `+0x1E == 1` at frame done does not mean "drawn this frame": the
update pass sets it (`0x800782AC stb r19,-0x02(r21)`) before the draw, and the draw's gate path clears
it for the slots it drops (`0x80086FDC stb r28,0x1E(r6)`). Measured: the 11 slots flagged at the end
of 1499 are exactly the 11 blocks the list gains at 1500 - same three vertex words, same `0026`
operand, in the order table's order. So frame *f*'s output is computed from *f-1*'s flags.

**What the dump reproduces.** Walking `[r2+0x488]` (105 entries), taking the slots with `+0x1E == 1`,
dropping those with `(x - camX)² + (z - camZ)² < 0x30D40`, and emitting `0026 <+0x28> ×3` after
`spanVertex(+0x2C, +0x30, +0x34)`:

    probe dump: slots=11 reproduced=11/11 of the fixture's last blocks (139 total)
                camera=259392/179520 texturePairs=768/768 dump=true

That is the first time the twelve halfwords come out of the game's captured state rather than out of
the fixture: six vertex halfwords and the tile word, for those eleven blocks, in order.

**The texture halfwords are table reads, exactly.** For all 128 textured records in frame 1500's list,
each pair is `(s16(table + 0x800 + at), s16(table + at))` for some even `at`:

    pairs found as (table+0x800, table) at the same offset: 384/384
    records with all three pairs found: 128/128

so the six halfwords are three table lookups. The offsets are the only remaining unknown per record -
for the first few, `0x3E/0x2E/0x6C`, `0x04/0xFE/0xF2`, `0x0C/0x26/0x98`. The table itself is not even
dynamic: `dumps/p117-1500-sin.bin` is byte-identical to `dumps/ram.bin` at `0x800C8420`, so §58's
"a whole-image scan finds nothing" was a scan with too narrow a filter (the first step is 50, not
~100) and the table is static data, not built at run time.

**What still fails, measured.**

1. **128 of the 139 blocks are not this loop's output.** Across 131 dumped frames (1490-1620, every
   slot of every frame, ignoring the flag), only 11 of the fixture's vertex triples exist as segment
   slots - the same eleven, at 1499. `match118.py` prints `11/139`. §57's "textured span block" is a
   merge of two emitters: the `0021` head is the object record `0x8002FABC` writes, and the
   `0026 … 0056 … 003F 000D` tail after it belongs to a span record whose own `000C 0018 <vertex>
   0027` head precedes the object head. `spanBlocks`' boundary is a heuristic over that
   interleaving, not a decoded structure - which is why those 128 records have no slot: their
   positions come from the object side (`[r2+0x570]`, the per-slot words at `[r2+0x604]`), and no
   probe has dumped *those* at frame 1500.
2. **The two halves are not joined.** I can reproduce the six vertex halfwords for 11 blocks from
   the segment dump, and the six texture halfwords for 128 records as table reads with recovered
   indices, but not both for one record from captured state alone: the eleven slot blocks are plain
   (no `0021`), and the textured records are the object emitter's.
3. **Frame numbering does not line up between runs.** At my frame 1500 the list has the road pass's
   first eleven blocks; the fixture's has 139, i.e. its run had the pass running ~12 frames longer.
   `-seconds_to_run` is wall-clock, so frame counts drift between sessions and "frame 1500" is not
   the same game frame in two runs. The road geometry agrees (`0x2BFD8` etc. match), so the state is
   the same *position*; only how many frames of history the list holds differs.

Checks: `verify-frame` exit 0 (`FRAME PATH MATCH`, `field=true dump=true` - the new §15 reads the
dumps and asserts the eleven-block reproduction and the 768 table reads), `verify-console` exit 0
(`MATCH`), `compare-frame` exit 0 (0 differing pixels).

## 60. The object side: where the 128 `0021` positions actually live

§59 named `[r2+0x570]` and `[r2+0x604]` as the object side and could not reproduce the 128 `0021`
position triples. The probes say those two are the wrong tables, and the array that does hold them is
`0x803E3F68`-adjacent: `0x803E3FF4 + i*0x3C`.

**What `[r2+0x570]` is.** `probe119.lua` dumped it at frames 1499-1501 (`objrec`, the six 0x30-byte
records exactly as `0x8004F994` walks them: base `-0x0C`, stride `0x30`) plus 0x2000 bytes either side
— `objlo`, `objhi` — and `[r2+0x604]`'s 0x100 bytes. The six records are dispatch descriptors, not
object data: `+0x0C = 7`, `+0x14 = 3`, `+0x1C = 0x12` in all six, and a small count at `+0x04`
(`0x42, 0x41, 0x37, 0x40, 0x42, 0x3F`). They hold no pointers and no coordinates. **0 of the 128
triples appear anywhere in those 0x4000+ bytes**, and 0 of the object angle values appear in
`[r2+0x604]`'s 0x100 bytes (119 distinct halfwords there, none of them 23, 31, 54, 2, 121 or 127).
`[r2+0x604] = 0x8017F0E8` starts `0x0000085E 0x085A 0x085D 0x085C 0x0859 0x0858 0x085B 0x000002F8`.

**Finding the array.** `probe120.lua` scans all 4 MB of program space at frame 1500 for three
consecutive words equal to a fixture position. Each target has exactly one hit:

    scan span0 00040BF2 0000005C 0002BFD8 -> 1 hits   at 8026F7F0
    scan obj0  00040715 0000006E 0002BEF2 -> 1 hits   at 803E3FF4
    scan obj1  00040718 00000069 0002BEF2 -> 1 hits   at 803E4030
    scan obj2  00040714 00000056 0002BEF3 -> 1 hits   at 803E406C

The control is exact: `0x8026F7F0 = 0x8026F724 + 4*0x28 + 0x2C`, the `x` word of segment slot 4 -
the slot the order table's first entry (`idx = 4`) flagged, which §59 already reproduces. The object
hits are 0x3C apart, so the object records are `{x, y, z}` at `+0x00/+0x04/+0x08` of a 0x3C-byte
record. For the four scanned triples the search is exhaustive over 4 MB and each has exactly one home, so
those three object positions exist nowhere else in the image - not in the descriptor table, not in
`[r2+0x604]`, not in a copy. Measured for those three only: the other 125 records were located by
index in the next measurement, not by this scan.

**What the record holds.** `probe121.lua` dumps `0x803E3C00 + 0x2800` and the six descriptors again.
All 128 `0021` records' positions are found, and all 128 sit at exactly `0x803E3FF4 + i*0x3C`, in list
order (positions 128/128). One record:

    +00 00040715   +04 0000006E   +08 0002BEF2      x y z
    +0C FFFFFFEA   +10 00000020   +14 FFFFFFF2      signed, small
    +18 0017001F   +1C 00360017   +20 001F0036      six halves: 23 31 54 23 31 54
    +24 00000000   +28 00000001   +2C 00000000   +30 00000000   +34 00000000
    +38 00010000                                     1.0 in 16.16

In record 0 the six halves are the same three values twice, and the odd-offset ones (`+0x1A`,
`+0x1E`, `+0x22`) are `31, 23, 54` - half of the byte offsets `0x3E`, `0x2E`, `0x6C` that
`table117.py` had recovered from the fixture's texture pairs by search (the table is indexed in
halfwords). Measured: using those three halfwords as `spanTexture` indices reproduces all 128 texture
pairs (`texture=128/128`), so the port reads the angles from the record instead of searching for them.
That is measured at frame 1500 only - at frame 1560 the same six words hold values as large as
713/961/1674 (§64), so "the halves are angle indices" is a frame-1500 property, not a
permanent one. `[r16+0x0C/+0x10/+0x14]` at `0x8002F3C4` is a *different* struct (that emitter
path writes `000B`/`000D` records into the list through the cursor at `[r18+0x18]`), not this one.

**All twelve halfwords, per record, from the dump.** The check is mechanical: for record `i`, take
`0x803E3FF4 + i*0x3C`, read `+0x00/+0x04/+0x08` as the six position halves and call `spanTexture` over
the static table with `[+0x1A, +0x1E, +0x22]` for the six texture halves:

    object dump: records=128 positions=128/128 texture=128/128 at=803e3ff4 stride=0x3c obj=true

So each `0021` record is now reproduced from captured state alone: 128 of 128 records, twelve of
twelve halfwords each. (The earlier `127/128` in `angles121.py` was a lookup artefact. Measured: indices 108 and 110 hold
the identical position triple - the only duplicate pair in the 128, hence 127 distinct - so matching
by value collapsed them; addressing by index does not.)

**What is still not computed.** The twelve halfwords of the *record* are computed; the record is not.
Each one is emitted from one 0x3C-byte entry of a RAM array, and nothing in the port produced that
entry when this was written - **§66 now does**, from the block plus three supplied words; their
origin is still unestablished:

1. **The three position words** (`+0x00/+0x04/+0x08`) and the three angle halves
   (`+0x1A/+0x1E/+0x22`) are read from `0x803E3FF4 + i*0x3C`. This section first attributed them to the
   per-object update (`0x8000C704`) and the six descriptors at `[r2+0x570]`; §61 disassembles
   both and shows neither writes these fields, and §64-§65 do not find the producer either, so
   *where the values come from is unestablished*. Measured: six of the twelve halfwords are captured
   RAM and six are derived from two captured fields; zero are computed from track state.
2. **Which object a record is** is not decoded. The list order matches the array order, but what
   selects these 128 records - a ring cursor, a cull test, a per-record flag - is not identified, so
   the port cannot decide that a given record *should* be emitted.
3. **The span blocks' six vertex halfwords** stay in the same position as §59: reproduced from the
   segment slot's `+0x2C/+0x30/+0x34`, which §59 attributes to the ring allocator's
   `srawi(...,8)` of the lane struct at `[r2+0x58]` (that attribution is §59's measurement, not
   re-measured here). In the port they are captured, not computed.
4. **Frame alignment** is unchanged: the 128 object records and the 11 span records in frame 1500's
   list were written by different runs of the pass, and only the eleven span records align with the
   captured frame by value in walk order.

Checks after the change: `verify-frame` exit 0 (`FRAME PATH MATCH`, new §16 asserts both halves of all
128 records - `positions=128/128 texture=128/128`), `verify-console` exit 0 (`MATCH`), `compare-frame`
exit 0 (0 differing pixels).

## 61. The two routines ported, and the measurement that they are not the record writer

§60 ended by naming the per-object update `0x8000C704` and the six descriptors' handlers as the
producer of the 0x3C-byte records at `0x803E3FF4`. Both are now decoded and ported. The measurement
says that attribution was wrong: neither writes those records.

**`0x8004F994`, the six-descriptor pass.** Ported as `descriptorHandler` / `descriptorPass`
(`port/src/game-list.js`), with the addresses in the doc comment. Decoded, instruction by
instruction:

    8004F9AC  addic r29,r3,-0x0C        r29 = [r2+0x570] - 0x0C
    8004F9B4  lwz   r31,0x0578(r2)      r31 = 0x800AAC10, the delta table
    8004F9B8  lwz   r28,0x057C(r2)      r28 = 0x8004E414, the base the deltas are added to
    8004F9C4  lwzu  r3,0x30(r29)        r29 += 0x30; r3 = [record+0x00]
    8004F9C8  cmpi cr1,r3,0 / beq 0x8004FAC4      a zero flag skips the record
    8004F9D0  lwz   r4,-0x1C(r29)       type = [record+0x14]
    8004F9D8  rlwinm r3,r4,2,0x7C       index = (type << 2) & 0x7C
    8004F9DC  cmpli r4,0x14             type > 0x14: no handler
    8004F9E0  lwzx  r3,r31,r3           delta = table[index]
    8004F9E4  addic r4,r5,0x0001        counter = [record+0x04]
    8004F9E8  stw   r4,0x0004(r29)      [record+0x04] = counter + 1
    8004F9EC  addc  r3,r3,r28           handler = delta + 0x8004E414
    8004F9F4  mtspr lr,r3 / blr         jump
    8004FAA8  lwz   r3,0x0008(r29)      limit = [record+0x08]
    8004FAB8  cmp cr1,r3,r4 / bgt       limit > counter: keep
    8004FAC0  stw   r27,0x0000(r29)     else clear the flag (r27 = 0)
    8004FAC4  addic r30,r30,0x0001      cmpi r30,6 / blt 0x8004F9C4

The table at `0x800AAC10` holds 16-bit deltas; with `+0x8004E414` they resolve to seven distinct
addresses: types 0, 1, 2, 3, 4, 10, 20 to `0x8004F9FC`, `0x8004FA08`, `0x8004FA70`, `0x8004FA7C`,
`0x8004FAA0`, `0x8004FA88`, `0x8004FA94`, and types 5-9 and 11-19 to `0x8004FAA8`, which is the post
step itself.

Run over the frame-1500 dump (probe119's `objrec`, six 0x30-byte records from `[r2+0x570] - 0x0C`):

    object pass: active=1/6 type=3 handler=0x8004fa7c bl=0x8004eaec counters=42,41,37,40,42,3f pass=true

**One** descriptor is live (`[0x80300B20] = 1`), its type is 3, so the port resolves `0x8004FA7C` -
and the image at that address is `addi r3,r30,0` followed by `bl 0x8004EAEC` (`0x8004FA80` =
`0x4BFFF06D`), which the check recomputes from the `bl` displacement rather than assuming it. The
counters are the six `[record+0x04]` words.

**What the handler does.** `0x8004EAEC`: `r4 = 0x30 * arg`, `r3 = [r2+0x570] + r4`, `r5 = [r3+0x00]`,
`r4 = [r3+0x10]`, then a `ctr = 0x100` word copy from `((r5 + 4) << 10) + 0x74030000 + 0x7FFC` to
`((r4 + 4) << 10) + 0x74030000 + 0x7FFC` (`0x8004EB10`-`0x8004EB3C`), and `stw r5(0),0x24(r3)`. It is
a 256-word CG-board transfer between two of the descriptor's own address fields. It writes no record.

**`0x8000C704`, the per-object update.** Ported as `inputBoardBytes`. `lha 6([r2+0x58])` is a
selector (`0x8000C70C`), `[r2+0x60]` is a 16-byte-stride entry table (`0x8000C710`-`0x8000C71C`),
`+0x04`/`+0x06` of the entry are two shift counts (`0x8000C730`), the entry's first word is a pointer
whose first byte is shifted by them (`0x8000C728`, `0x8000C738`-`0x8000C744`), the three masked parts
are `(hi & 7) * 8 + (lo & 3) * 4 + (flag & 3) * 4` (`rlwinm r7,3,0x18` at `0x8000C74C`,
`rlwinm 2,0xC` at `0x8000C748` and `0x8000C754`), and two bytes go to `0x7D050001`/`0x7D050002`
(`0x8000C774`, `0x8000C778`). Frame 1500's state: `selector = 0`, entry `0x7D05000C`, shifts `0` and
`2`:

    input board: selector=0x0 entry=0x7d05000c shifts=0/2 index=0x50 bytes=0000 board=true

The index is computed from a synthetic flag byte of `0xFF`, and the two written bytes are not
verified against the game: the entry's pointer is IO space (`0x7D05xxxx`) and the word table at
`[r2+0x64]` was never captured, so only the addressing arithmetic is checked. That limit is real, not
a simplification.

**Why neither can be the writer, measured.**

1. The handler registry is one live descriptor whose handler is a CG-board copy that stores to
   `+0x24` of the descriptor only. No `stw`/`sth` in `0x8004EAEC`-`0x8004EB44` touches a
   position or an angle field.
2. `0x8000C704` writes exactly two bytes, to `0x7D050001`-`0x7D050002`, and one byte back into the
   entry's structure (`0x8000C7A8`). Nothing else.
3. The store offsets the record carries do exist, but in the 0x28-stride **segment** table: the
   `sth rX,0x22` / `stw rX,0x38` pairs at `0x80075E04`-`0x80075E20` and `0x8007601C`-`0x80076030`
   are preceded by `lwz r12,0x484(r2)` (`0x80075DBC`), `[... +0x18] * 0x28` (`0x80075DD0`-`0x80075DDC`)
   and followed by `cmpi r9,0x69` (`0x80075E38`) - the slot ring, not the object array. There are 801
   such store sites in the image, counted but not inspected. The two blocks above are the evidence
   that the region's stores belong to the slot ring; that *every* site in 0x80075xxx-0x80077xxx
   resolves to that table was not tested site by site.
4. The array is not baked data. Measured: `dumps/ram.bin` (the static program image) at
   `0x803E3FF4 + i*0x3C` differs from the frame-1500 dump for all 128 records. That the difference is
   *per-frame* is not shown by this comparison - it is measured separately in §64, where 1,065
   of 1,920 words change between frames 1500 and 1560. Which routine rewrites it stays unestablished.

**What this leaves.** The six position halfwords and the three angle halves of every record stay
captured RAM. What changed is that the two routines §60 blamed are now ported, cited, and excluded by
measurement - the search for the writer starts again from the 0x3C stride, not from
`0x8000C704`/`0x8004F994`. The next instrument is a write watchpoint on `0x803E3FF4` in an
interactive debugger session (`debug-capture.md`), which this pass could not drive headless.

Checks: `verify-frame` exit 0 (`FRAME PATH MATCH`, new §17 prints `object pass: … pass=true` and
`input board: … board=true`), `verify-console` exit 0 (`MATCH`), `compare-frame` exit 0 (0 differing
pixels).

## 62. Correction to §61: `inputBoardBytes` had the third term and both bytes wrong

§61's `inputBoardBytes` was wrong in three places, and its check could not see any of them because it
pinned a flag byte of `0xFF`, where every reading of the disputed term coincides.

**The term.** Re-reading `0x8000C740`-`0x8000C75C`:

    8000C738  lbz    r6,0x0000(r5)   r6 = the byte
    8000C73C  lbz    r5,0x0000(r5)   r5 = the same byte
    8000C740  srw    r6,r6,r7        r6 = byte >> shiftLow    (r7 = lhz 4(entry))
    8000C744  srw    r7,r5,r8        r7 = byte >> shiftHigh   (r8 = lhz 6(entry))
    8000C748  rlwinm r5,r7,2,0x0C    r5 = (hi << 2) & 0xC
    8000C74C  rlwinm r7,r7,3,0x18    r7 = (hi << 3) & 0x18
    8000C750  addc   r7,r7,r5        r7 = (hi & 7) * 8 + (hi & 3) * 4
    8000C754  rlwinm r6,r6,2,0x0C    r6 = (lo << 2) & 0xC
    8000C75C  addc   r6,r7,r6        index = (hi & 7) * 8 + (hi & 3) * 4 + (lo & 3) * 4

Both `rlwinm`s at `0x8000C748` and `0x8000C74C` read `r7`, the **high**-shift value, before `r7` is
overwritten; only the last term at `0x8000C754` comes from `r6`, the low-shift one. The port had
`(hi & 7) * 8 + (lo & 3) * 4 + (lo & 3) * 4`.

**The two bytes.** `0x8000C770` is `rlwinm r6,r5,24,0xFF`: a 24-bit rotate then a byte mask, which
keeps bits 8-15, so the byte stored to `0x7D050001` is `(value >> 8) & 0xFF`, not `(value >> 24) &
0xFF`; and `0x8000C778` is `stb r5`, the low byte, not bits 16-23. The port had `>>> 24` and `>>> 16`.

**A flag byte that separates the readings.** With the captured shifts `0` and `2`, `0x0C` gives
`lo = 0x0C` and `hi = 0x03`, so the high-shift term contributes `(0x03 & 3) * 4 = 12` while the
misreading contributes `(0x0C & 3) * 4 = 0`. The check now pins:

    input board: selector=0x0 entry=0x7d05000c shifts=0/2 flag=0xc index=0x24(misread 0x18)
                 bytes=8a00 board=true

with `table64Word = 0x00012345` so the value is `0x02468A00` and the byte pair separates the two
shifts (`0x8A 0x00` against `0x02 0x46`). It also asserts `index !== misreadIndex`, so a future
regression to the old formula cannot pass.

**Verified by reintroducing the old formula**: `index=0x18(misread 0x18) bytes=0246 board=false`,
`verify-frame` exit 1 (`FRAME PATH NOT A MATCH`). Restored:

    input board: selector=0x0 entry=0x7d05000c shifts=0/2 flag=0xc index=0x24(misread 0x18)
                 bytes=8a00 board=true
    FRAME PATH MATCH

**What is still not verified** (unchanged from §61): the flag byte itself is synthetic - the entry's
pointer is IO space `0x7D05000C` and cannot be read from the captured dumps - and the word table at
`[r2+0x64]` was never captured, so `table64Word` is synthetic too. The addressing arithmetic, the two
masked terms and the two byte splits are now checked against the disassembly and are sensitive to the
three errors above; the *values* the game actually sends are not.

Checks: `verify-frame` exit 0 (`FRAME PATH MATCH`, `board=true`), `verify-console` exit 0 (`MATCH`),
`compare-frame` exit 0 (0 differing pixels).

## 63. The write watchpoint on `0x803E3FF4`: harness limits, and two candidates ruled out

The armed watchpoint did not produce a PC in this harness. What was measured, and what it excludes.

**The headless debugger exists.** A throwaway script (deleted with the rest of that pass; see
`tools/mame0289/README.md` item 7) ran the machine with
`-debug -debugger none` (no window, no UI) and reached 1100 frames:

    [p122] debugger ok=true type=userdata
    [p122] cpu.debug ok=true type=userdata

Enumerating the API next showed that `manager.machine.debugger` has `command` (a function),
`execution_state` and `visible_cpu`; `cpu.debug` has `bpset`, `wpset`, `bpenable`, `step` and `go`.
`dbg:command("help")` returns `true` with a `nil` result: the command runs, its output does not come
back to Lua.

**What does not work.** The same pass armed a watchpoint three ways and tried to read the PC; the run
died with a segmentation fault (`MAME EXIT=139`) on the watchpoint call. The probe and its log were
deleted with the rest of that pass (`tools/mame0289/README.md` item 7), so the exact lines are no
longer recoverable and none are quoted here - what survives is the outcome and the three spellings
tried.

`cpu.debug:wpset(space, addr, len, type)` - and the two shorter spellings - crashes the emulator, so
Lua-set watchpoints are out. The `pc=?` column in that run was a test error, not a missing API: those
reads came from frame and periodic callbacks, and `cpu.state` only works inside a CPU-context tap
(`tools/mame0289/README.md` items 2 and 7). The run crashed before it could have shown whether a
halted PC reads, so this pass did not establish that the PC is unreadable - it established that the
watchpoint cannot be armed from Lua. `wpset ... 4,w` in `-debugscript` with `-debugger none` ran normally to 1100 frames and logged
nothing. Whether the watchpoint armed and had no console to print to, or never armed at all, is not
distinguishable from that run.

So the watchpoint needs a console: `debug-capture.md`'s interactive session, where `wpset
803E3FF4,4,w` and `go` print the halted PC in the debugger view. That is a window the headless runs
here cannot open, and this pass did not drive one.

**Narrowing from the record's shape instead.** Three structural facts were used to constrain the
search, and none of them landed: positions at
`+0x00/+0x04/+0x08`, angle halves at `+0x18..+0x22`, and the constant `0x00010000` at `+0x38`.

- `stw x; stw y; stw z` triples with `+0x00/+0x04/+0x08` against one base register: **14 sites**
  (`0x80011F6C`, `0x80011F8C`, `0x8002A784`, `0x80033CB4`, `0x8003419C`, `0x8003C798`, `0x8004B8AC`,
  `0x8005B670`, `0x8005B6D0`, `0x8007A010`, `0x80083554`, `0x80085730`, `0x800862D8`, `0x800A3B84`).
  None of them also stores `+0x18..+0x22` or the `0x10000` at `+0x38` in the same block.
- `lis rX,1` followed within 0x40 bytes by `stw ?,0x38` matches **once** in the whole image:
  `0x8004AEFC`/`0x8004AF18`. That excludes this idiom, not every route to the value: a constant can
  also be loaded from a table or computed, and §64's census shows `+0x38` also holds `0x14000`,
  `0x18000` ... `0x2C000`, which `lis` alone cannot produce.
- The writer must also touch `+0x18..+0x22` as six halves. The dump's six are `a, b, c, a, b, c`, so
  the three angles are stored twice in order; a scan for six `sth` at `+0x18, +0x1A, +0x1C, +0x1E,
  +0x20, +0x22` against one base register with the register pattern `a, b, c, a, b, c` matches
  **0 sites** - the stores are interleaved with other work, as they are at `0x80075E04`, where a
  single `sth r10,0x22` sits among nine `stw`s.

**The two closest candidates, and why they are not it.**

1. `0x8004AEB8`-`0x8004AF40`: `r7 = [r2+0x5E8]`, `r5 = [r2+0x530]`, writes `0x10000` to `+0x38`
   (and `+0x54`, `+0x70`), `0xF800` to `+0x30`, `0x8080` to `+0x34`, and a scaled value to `+0x2C`.
   Its base is `[r2+0x530]` with offsets up to `0x70` - a 0x74-byte structure, no 0x3C stride, no
   angles, and no positions at `+0x00/+0x04/+0x08`.
2. `0x80085724`-`0x800857E4`: `r30 = [r2+0x228]`, then `x = bl 0x8003BC58(angle)`, `y` and `z` from
   `bl 0x8003BB84(angle, -0xB0 / 0x50)`, stored at `+0x00/+0x04/+0x08` (`0x80085730`, `0x8008573C`,
   `0x8008574C`), a difference at `+0x0C` (`0x80085770`), `sth` at `+0x10`/`+0x12` (`0x8008577C`,
   `0x80085788`) and a word at `+0x14` (`0x800857A8`/`0x800857C0`). The layout agrees on the three
   positions and then diverges: no `+0x18..+0x22`, no `+0x38`, and it writes **one** record per call
   through a cursor at `[r2+0x228]`, not 128 records at a 0x3C stride. Its twin at `0x800862D8` is the
   same shape.

**State.** The routine that writes `0x803E3FF4 + i*0x3C` is still unidentified, so §60's port still
reproduces the record from captured RAM and not from track state. The instruments that remain are the
interactive `wpset` in `debug-capture.md` (blocked headless: no console), and a wider static search
keyed on the `a, b, c, a, b, c` halfword triple rather than on the positions. The diagnostic scripts
and logs of that pass were deleted; what the harness can and cannot do is in
`tools/mame0289/README.md` item 7.

Checks unchanged: `verify-frame` exit 0 (`FRAME PATH MATCH`), `verify-console` exit 0 (`MATCH`),
`compare-frame` exit 0 (0 differing pixels). Nothing in the port changed in this pass.

## 64. Narrowing the 0x3C record writer by its other fields: what the field patterns give

§63 left two instruments: the interactive `wpset`, and a static search keyed on fields other than the
position. This is that search, plus the write-tap experiment it led to. Both come back negative, and
the negative is specific enough to stop repeating it.

**The record's fields, measured over all 128 records at frame 1500** (`dumps/p121-1500-obj.bin`, base
`0x803E3FF4`, stride `0x3C`; this corrects the "constant record" description in §60, which came from
record 0 alone):

    +00 / +04 / +08   position, world units             127 distinct triples of 128
    +0C / +10 / +14   three small signed words          28 / 30 / 27 distinct
    +18..+22          six halves a,b,c,a,b,c            124-128 distinct
    +24               always 0
    +28               0 or 1
    +2C               always 0
    +30               always 0
    +34               small index, 0..10
    +38               0, 0x10000, 0x14000 .. 0x2C000

So the trustworthy zero run is `+0x24/+0x2C/+0x30` with `+0x28` and `+0x34` varying, not the six-word
constant block §60 quoted.

**`+0x0C/+0x10/+0x14` are one constant subtraction from the position - at frame 1500.** Measured: for
all 128 records of that dump the difference is the *same* triple, `0x4072B / 78 / 0x2BF00`, with 0
violations (`+0x0C = x - 0x4072B`, `+0x10 = y - 78`, `+0x14 = z - 0x2BF00`). Inferred: that the triple
is the camera position - this pass has no second measurement of the camera to test that against.

The relation does **not** generalise across frames. In the frame-1560 dump of the same run the same
subtraction gives 127 distinct triples instead of one, and the record's six halves there reach
713/961/1674 where frame 1500 held 23/31/54. Two readings fit and neither is established: the 1560
sample is a mid-update state (its halves look half-old, half-new), or the fields mean something else
at that instant. Everything below therefore describes the frame-1500 arrangement, and "view-space
offset" is an interpretation of one snapshot. It remains true that the shape is not a useful
fingerprint: many structures store small offsets like these.

**Field-pattern scans, with what each returned.** All are full 4 MB image scans of `dumps/ram.bin`.

    pattern                                                              sites   verdict
    same source -> 0x2C/0x30/0x34 + a 0x38 store, one base                   3   2 struct clears
                                                                                  (0x8005B698, 0x8005B6F8,
                                                                                  +0x38 = -1), 1 segment-ring
                                                                                  writer (0x80077530)
    ascending stw 0x24,0x28,0x2C,0x30 on one base                            3   0x8005B690/0x8005B6F0 clear
                                                                                  a 0x40-byte struct; 0x80095B74
                                                                                  builds a pointer-filled 0x58
                                                                                  struct, not the record
    six sth to 0x18/1A/1C/1E/20/22 on one base                             153   too common; the record's
                                                                                  halves are not emitted that way
    ...of those, also >=2 stw to 0x0C/0x10/0x14 on that base                 1   0x8003C610 writes its halves
                                                                                  from +0x14 on (0x14..0x26),
                                                                                  a different layout
    three subf/subfc sharing a subtrahend, results -> 0x0C/0x10/0x14          1   0x80020CC4, an input routine
                                                                                  ([r2+0x220] table, mulhw /10)
    mulli ...,0x3C in code                                                   0   the single hit 0x802114B4 is
                                                                                  inside a data table
    lis 0x803E plus an 0x3FF4/0x3FF0/0x3FF8 immediate                        0   base and stride are never
                                                                                  materialised as immediates

Read together: the writer does not touch `+0x0C/+0x10/+0x14` and `+0x18..+0x22` in one block with any
of these shapes, and it never computes `index * 0x3C` or the array base inline. A field-keyed static
search cannot find it.

**The write tap, and why it does not attribute either.** A program-space write tap *is* a CPU-context
callback, so it should be the instrument §63 wanted (`probe125.lua`). It has to be installed at the
masked mirror: `install_write_tap(0x803E0000, ...)` is refused with "start address is outside of the
global address mask 7fffffff, did you mean 3e0000 ?". With `0x003E3FF4..0x003E3FF4+0x3C*128-1`:

    control tap 0x8026F000..0x8026FFFF (the segment ring)   670 writes by frame 1500
    record array tap                                        11520 writes = exactly 6 sweeps of
                                                            1920 words
    two dumps, frames 1500 and 1560                         1065 of 1920 words differ
                                                            (record 0 x: 0x00040715 -> 0x00040481)
    writes between those two dumps                          0

Measured: the array's contents change frame to frame (1,065 of 1,920 words between 1500 and 1560) and
the tap fires only in six bursts, all during boot - it sees none of that traffic. The segment-ring tap
records 670 writes over the same run, which is consistent with a ring that rewrites one slot at a
time, so that number does not by itself prove under-counting; the object tap's silence after boot is
the anomaly. Why it is silent (a writeback, a flush, a DMA path or an addressing alias would all look
like this) is not established here. On top of that, `cpu.state["pc"]`
inside a RAM tap returns `0xFF000750` for every write - not a code address - while `probe107` got real
PCs (`0x80002D50`) from a tap on the I/O window `0x74xxxxxx`. A RAM tap therefore reports neither the
right traffic nor a usable PC.

**State.** No writer identified; nothing ported for it. Both dynamic routes (watchpoint, tap) and the
field-keyed static route are now measured failures, so the next attempt should be the interactive
`wpset 803E3FF4,4,w` session in `debug-capture.md`, or a static search keyed on the *reader* of the
array rather than on its writer.

Checks unchanged: `verify-frame` exit 0, `verify-console` exit 0, `compare-frame` exit 0. `port/src`
was not touched in this pass.

## 65. The array from the reader side: no 0x3C pointer stride, and only boot passes read it

§64 closed the writer hunt from the field side. This is the other direction - find the code that
walks `0x803E3FF4 + i*0x3C` and work back from it. Measured: no code in the image computes
`i * 0x3C`, and none advances a pointer by 0x3C that it then dereferences, so there is no stride-based
walker to start from. The read taps then show six boot-time passes reading the records and nothing
visible through the program space afterwards - visible, not necessarily absent.

**No stride is ever computed.** A scan of the whole 4 MB image finds `mulli ...,0x3C` only at
`0x802114B4`, which sits inside a data table (`unidasm` turns the surrounding bytes into `twi` and
unknown words rather than a coherent routine). `addi/addic ...,0x3C` occurs 91 times (an earlier count of 93 included the two `addis rX,r0,0x3C`
sites, `0x80105048` and `0x801C2E44`, which build 0x3C0000 and so are not the constant 60). Every one
of the 91 was classified by its form and by the first instruction that reads the register within the
next 40 instructions:

    form                    count  what it is
    li rD,0x3C                 47   the constant 60 (ra = 0)
    addi rD,r1,0x3C            22   a local stack slot, not a stride
    addi rD,rA,0x3C (A != D)   19   base + 0x3C field offset
    addic rD,rD,0x3C            3   self-add of an already loaded value

    of the 47 li:            8 stored straight into a structure, 3 used as a loop count / compare,
                             8 self-added, 1 in arithmetic, 3 shifted, 24 with no use in 40 insns

The fourteen sites in the object region, individually:

    0x80075F30 li r27 -> stw @0x80075F9C   0x80078C18 li r0  -> no store in 40 insns
    0x800767CC li r3  -> stw @0x80076804       (pairs with li r4,0x3B at 0x80078C1C)
    0x80076BBC li r11 -> stw @0x80076C0C   0x80078D0C li r5  -> stw @0x80078D10/14/18
    0x80076D04 li r11 -> stw @0x80076D54   0x80076180 li r5  -> no use in 40 insns
    0x80076EEC li r23 -> stw @0x80076F28   0x80079C98 li r8  -> no use in 40 insns
    0x8007665C li r28 -> cmp  @0x80076684  0x8007A0C8 li r6  -> no use in 40 insns
    0x80079E14 li r5  -> cmp  @0x80079E60  0x800795B0 stack r1+0x3C -> no use in 40 insns
    0x80077020 li r4  -> shifted @0x80077074

(That is all fourteen: six store the constant, two compare against it, one is shifted, five are not
used inside the window. Separately, 0x80078D00-0x80078D18 stores 0x2D/0x3C/0x4B/0x5A/0x69 =
45/60/75/90/105 into successive offsets of one structure - a measured table of values, not a stride.)

So the earlier blanket "all thirteen store the number 0x3C" was too strong on both counts: the region
holds fourteen sites, and only six of them store the constant. Five have no measured use at all, so
their role is not established here.

The three self-add sites are value arithmetic, not pointer walks, and each loads its operand first:
`0x8009C0C4 lha r7,0x0008(r27)` then `0x8009C0CC addic r7,r7,0x3C` then `rlwimi`/`stw` (8.8 fixed
point); `0x8009C684/690` then `0x8009C694 addic r11,r11,0x3C` then `rlwimi`/`stw`;
`0x800A8E28 lwz r5,0x0018(r30)` then `0x800A8E30 addic r5,r5,0x3C`, masked with `and 0xFF` and passed
as a counter (the next one is 0x3D). No site in the image computes `i * 0x3C` and no site advances a
pointer by 0x3C that is then dereferenced.

**The field-offset match is a decoy, and it is the segment ring.** Scanning for blocks that load the
record's offsets on one base (`0x0C/0x10/0x14/0x18/0x1C/0x20/0x34/0x38`) gives 54 hits. The largest
cluster, `base r21` at `0x80078278`-`0x80078AEC`, looks exact - it loads `+0x0C/+0x10/+0x14` and
`+0x18/+0x1C/+0x20` - and it is routine `0x800781C4`, the segment update:

   800781cc  lwz  r3,0x0484(r2)      base = [r2+0x484], the segment table
   800781dc  addic r21,r3,-0x0008    r21 = table - 8
   8007821c  lbzu r0,0x0028(r21)     walk step 0x28  <- not 0x3C
   80078284  lwz  r3,0x0018(r21)     +0x18 = x velocity
   80078288  addc r0,r0,r3           +0x0C = x position
   8007828c  stw  r0,0x000C(r21)     ... same for +0x10/+0x1C and +0x14/+0x20

So in that routine `+0x0C/+0x10/+0x14` is a live position and `+0x18/+0x1C/+0x20` is its velocity.
Two vertex-shaped structures collide on offsets; only the stride separates them, and only 0x28 fits.
The remaining 50-odd hits (`0x8000FA5C`-`0x8000FBB8`, `0x80034210`, `0x80084C68`-`0x80084E84`, ...)
load similar offsets, but none of them has a 0x3C literal or pointer step in the same routine. That
does not prove they never touch the array - only that they do not walk it with a 0x3C stride.

**What the read taps actually show** (`probe126.lua`, `run126.log`). Three read taps on one record,
frames 0-1500:

    A  +0x00 world x        0x803E3FF4            6 reads
    B  +0x18 angle halves   0x803E400C..0x803E4017  18 reads  (= 3 words x 6)
    C  +0x38 page word      0x803E402C            6 reads

The 1:3:1 ratio is exactly word-granular reads of the tapped words, so the counts are not a granularity
artefact. Measured: the tapped fields are read six times, first at frame 19, last by frame 100, and
never again to frame 1500. Inferred: that those six reads are *whole-record passes* (one x word, three
angle words and one page word per pass) - the grouping follows from the ratio, not from a captured
instruction trace. All at five pcs, `0xFF00078C`, `0xFF000790`, `0xFF000814`, `0xFF000820`,
`0xFF000824` - none a code address, so even the boot copy is not attributable (README item 8).

**What the reader proves.** Six boot passes read the records, 11,520 writes (= 6 sweeps of 1,920
words) fill them during the same window, and after frame ~100 the contents keep changing (1,065 of
1,920 words differ between frames 1500 and 1560) with no CPU read or write visible at all. What that
establishes is narrower than "there is no writer": it establishes that no writer *is visible through
the maincpu program space* between frames 19 and 1500. Invisibility is not absence - the per-frame
update demonstrably happens, so some producer exists. It is either a DMA or side-channel path that
MAME does not route through that space, or code reached through a different space or mapping. This
pass measured neither, so the producer stays unidentified rather than ruled out, and no address range
can be declared free of it. The Real3D/DSB DMA side is the obvious suspect on Model 3 hardware; that
is a hypothesis, not a measurement.

**Consequence for the port.** Whatever produces the 0x3C records, the port cannot lift it from the
disassembly today, so what it does with the array is *decode* it (§66, `readObjectRecord`): the
position, the `+0x0C` view triple, both angle triples, and the three per-object words, with the
frame-1500 subtraction and the one-triple packing kept as measurements rather than as code. If the
producer later turns out to be PPC code, this conclusion is revised with it; the measurements above do
not support saying the code does not exist.

Checks unchanged: `verify-frame` exit 0, `verify-console` exit 0, `compare-frame` exit 0.

## 66. The record decoded: seven captures, six frames, 896 records round-trip

§60 ended with twelve halfwords reproduced and no entry, §64 measured the field census and the constant
subtraction, and §65 found no code producing the array. This section turns that layout into a decode in
the port - `readObjectRecord` takes a 0x3C record apart and `objectRecordBytes` puts it back - and
asserts the round trip on seven captures of six frames (896 records), a stronger check than §16's
twelve halves, because a wrong offset, width or byte order now fails on all seven at once.

**The layout, word by word**, measured on `p121-1500-obj.bin`:

    +00/+04/+08   the block's six `0018` halves as three big-endian words       128/128
    +0C/+10/+14   the same three words minus a frame constant                    128/128, frame 1500 only
    +18/+1C/+20   six halves: two triples end to end                            see below
    +24/+2C/+30   zero                                                          all seven captures
    +28/+34/+38   three per-object words, never derived                          see below

Nothing in the port computes any of it. The two relations that once read as formulas - the subtraction
with its `0x4072B / 0x4E / 0x2BF00` and the one-triple packing - are kept below as measurements of a
single frame.

**What the seven captures measure.** Each column is one capture, compared with the capture to its left
unless the row says frame 1500. 1500/p121 and 1500/p127 are two read paths over the same state and are
byte-identical; frame 1501 is captured twice (probe129 and probe130) and is also byte-identical, so
frame numbering is stable across runs.

| measurement | 1500 | 1501 | 1502 | 1503 | 1530 | 1560 |
| --- | --- | --- | --- | --- | --- | --- |
| words differing from the previous capture | - | 764 | **0** | 764 | 829 | 1,033 |
| records changed | - | 128/128 | **0/128** | 128/128 | 128/128 | 128/128 |
| of which position / view | - | 381 / 128 | none | 381 / 128 | 376 / 183 | 377 / 294 |
| of which `+0x18` / `+0x1C` / `+0x20` | - | 128 / 127 / 0 | none | 128 / 127 / 0 | 128 / 128 / 14 | 109 / 128 / 75 |
| of which `+0x28` | - | 0 | none | 0 | 0 | 50 |
| first triple / its frame-1500 value | 1 | 2 | 2 | 3 | 12, 14 or 16 | 12..31 |
| second triple unchanged from the previous capture | - | 128/128 | 128/128 | 128/128 | 114/128 | 53/128 |
| second triple equals the previous capture's first triple | - | 128/128 | 0/128 | 0/128 | 0/128 | 0/128 |
| `pos - view` distinct triples | 1 | 127 | 127 | 127 | 127 | 127 |
| `+0x34` and `+0x38` equal to frame 1500 at the same index | - | 128/128 | 128/128 | 128/128 | 128/128 | 128/128 |
| positions shared with frame 1500 | - | 0 | 0 | 0 | 0 | 0 |
| largest single-axis move from frame 1500 | 0 | 37 | 37 | 72 | 390 | 780 |
| distinct positions in the frame | 127 | 127 | 127 | 127 | 127 | 127 |
| `+0x28` | 1 in 127, 0 at 127 | same | same | same | same | 1 in 77, 2 in 50, 0 at 127 |

**The array is written every other frame.** 1501 and 1502 are identical over all 10,240 bytes, so
nothing was written between them, and each write changes 764 of the 1,920 words. The first triple says
the same thing from the other side: one increment per write, 2x at 1501 and 1502, 3x at 1503 - and 16x
at 1530 with 31x at 1560 work out at one write per two frames (15 writes over the 29 frames to 1530, 30
over the 60 to 1560). Net differences over long gaps are one write's worth for position and view,
because those are overwritten each time while only the angle words accumulate - which is why 1501 to
1530 differs in 834 words rather than in 14 times 764.

**The per-object words belong to the slot, not the frame.** `+0x34` (0..10) and `+0x38`
(`0x10000..0x2C000` in steps of `0x4000`) are identical at the same index in all seven captures -
128/128 against frame 1500 in every one, including the 60-frame span to 1560 - while every object moves
(up to 780 units on one axis) and only 127 of the 128 positions in a frame are distinct. Within a frame
that also makes them constant per position, with the one duplicate pair (records 108 and 110) sharing
`+0x34 = 5` while differing `0x10000` against `0x14000`. No position occurs in two captures, so the
position-keyed form of the question cannot be asked across frames and does not need to be. `+0x28` is
the same kind of state: 1 in 127 records with 0 at index 127 through frame 1530, then 2 in 50 records
by 1560. No formula reproduces `+0x34` or `+0x38`: zero hits over all 128 records for every source in
`x, y, z, x+z, x-z, x^z, a, b, c, a+b+c, a^b^c, index`, every shift 0..28, every mask `7 / 0xF / 0x1F`,
and every `src mod n` for `n = 3..17`. Where they come from is unestablished - the same standing as the
positions and angles in §60.

**Index 127 is a live object with zeros, not a sentinel.** Its position is exactly block 127 of the
frame's own list - a 52-byte textured block at list offset `0x25C8`, one of the 128 that §16 reproduces
- and it carries `+0x28 = +0x34 = +0x38 = 0` in every capture. Calling that padding would need a frame
in which it is *not* part of the emitted set: fewer than 128 blocks, a write count that stops before it,
or its position missing from the list. Nothing measured distinguishes zeros-as-data from
zeros-as-padding yet.

**The three zeros are the one value asserted rather than a relation.** §18 counts `+0x24/+0x2C/+0x30`
on every capture (`zeros=896/896`), so a frame that starts writing there fails instead of quietly
widening the decode; flipping one byte of record 0's `+0x24` in the 1530 capture drops it to 895/896
and exits 1. A field nobody asserts is a field that drifts.

**The subtraction is frame-1500 only.** At 1500 `pos - (+0x0C/+0x10/+0x14)` is one triple, 128/128,
`0x4072B / 0x4E / 0x2BF00`; in every later capture it is 127 distinct triples, which is what §64
measured from the tap run and these captures confirm by another route. So the constant is that frame's
value, not a per-frame rule, which is why it lives here and not in the port.

**The six halves are two triples, and the second is not a copy of the first.** At 1500 both triples are
equal (record 0: `23 31 54 23 31 54`), so a one-triple packing reproduces that frame on all 128 records
- and nothing else: at 1560 it matches 0 of 128 (record 0: `713 961 1674 23 31 54`, record 1:
`3683 58 3509 -127 -2 -121`). The second triple does not move between 1500 and 1503 at all (128/128
unchanged at every step, and still equal to the frame-1500 first triple at 1503) while the first doubles
twice, so the 1500-to-1501 match was the initial state, not a one-frame lag: it is neither the previous
frame's value nor the previous write's. It changes for 14 of 128 records between 1501 and 1530 and 75
between 1530 and 1560, and nothing captured here shows when or why.

**The first triple is not a static angle.** It advances one unit per write, so the frame-1500 values are
a single sample: 2x at 1501 and 1502, 3x at 1503, then 16x in 104 records, 14x in 19, 12x in 4, plus one
record whose base changed, at 1530; 12x to 31x at 1560, with 46 records at 31x and 17 records lower than
at 1530. §60's "the three halves are texture indices" is that frame-1500 reading, which is what the port
reproduces.

**The angles are recoverable from the list.** `spanTexture` is injective over the 4096 table indices on
frame 1500: each of the 128 records' three `(sin, cos)` pairs inverts to exactly one index, 384 of 384,
and those recovered indices are the dump's own odd halves (so `spanTexture` over them round-trips the
block's six halves too). `textureAngleIndex` and `textureAngles` build that inverse once from
`[r2+0x38]`, and §18 checks the decoded triple against the block's own three angles - as a set, since
the block's halves imply the same three rotated (it reads them at `+0x1A/+0x1E/+0x22`) - 128 of 128.

**Evidence kept apart, and the controls.** `probe127.lua` re-captures frame 1500 through the other read
path - one bulk `sp:read_range` into `dumps/p127-1500-obj.bin`, where probe121 used a per-word
`sp:read_u32` loop parsed by `parse121.py`; the probe cross-checks every word between the two paths (0
of 2,560 differed) and the files are byte-identical. `probe128.lua`, `probe129.lua` and `probe130.lua`
add 1560, 1501, 1530, 1502 and 1503 the same way, each with its own in-probe per-word check (0 of
2,560). The three per-object words also sit in `tools/fixtures/obj-1500-supplied.txt` (128 lines,
transcribed from p121 by `tools/mame0289/obj-fields.py`, provenance in its header), which §18 asserts
against the decoded frame-1500 capture as a statement about the table. That separation replaces an
earlier version in which the check read those three words out of p121, fed them back into a builder and
so asserted 12 of the 60 bytes against themselves. Two controls remain: raising record 5's `+0x34` by
one in the table drops `fixture` to 127/128 and exits 1 with `roundtrip` still 896/896, and the byte
flip above drives `zeros` to 895/896. Two retired with the formulas they exercised - shifting the
origin by one unit then dropped full matches to 0/128 and rotating the packing to 2/128 - because those
formulas are no longer in the port.

**The console watch is still blocked headless.** 0.289 accepts `-debugscript <file>` and `-debuglog`,
and the script runs - `debug.log` gets the debugger banner and the machine reaches its time limit - but
a watchpoint armed that way whose action is `logerror` writes nothing to `error.log` or `debug.log`. The
control says why: the same script watching `0x80250400`, a range the list pass writes constantly, also
logs zero hits. Under `-debugger none` the action never executes, which is README item 4 measured again
from the script side rather than from a breakpoint. Watching `+0x18..+0x22` still needs an interactive
`wpset` (`debug-capture.md`, §52); the cadence above was settled by content, not by watching stores.

**What this does not establish.** The writer is unidentified (§65), so the port decodes bytes, not
code: nothing here says the machine computes these words or in this order, only that its record has
them. Which 128 records a frame emits is still undecoded (§60, item 2) - the check feeds the frame's
own textured blocks. The second triple's write schedule, the meaning of the three zeros, and the source
of `+0x28/+0x34/+0x38` are all unmeasured.

Checks after the change: `verify-frame` exit 0 (`FRAME PATH MATCH`, §18 line `object record:
records=128 captures=7 frames=6 roundtrip=896/896 positions=128/128 angles=set 128/128
fixture=transcribed 128/128 zeros=896/896 slot34=128/128 slot38=128/128 moved=128/128
origin=4072b/4e/2bf00 viewTriples=1/1/127/127/127/127/127 write=true rec=true`), `verify-console` exit
0 (`MATCH`), `compare-frame` exit 0 (0 differing pixels).

## 67. The application stage: entry points, shared-RAM reads and Voodoo writes

Source: `dumps/p227-prog-2000.bin`, probe227's frame-2000 dump (40,514 non-zero of 65,536
words over `0x20000`-`0x2FFFF`), disassembled with
`unidasm -arch sharc -basepc 0x20000 -norawbytes`, and `tools/mame0289/dsp-map.py`, which
walks control flow from the bootstrap entry, the 4-word vector slots and the code
addresses in the dispatch table, then reports every instruction that touches one of the
DSP's windows. Measured sizes: the block at `0x28283` scanned 512 words, **281 of them with
an address in `0x20040`-`0x2FFFF` and 180 distinct handler starts** - of which only entries
`0x00`-`0x110` are the dispatch table, the rest being data (67.2, probe228); the walk
reaches **17,623 of 65,536 words**, in **124 ranges of 8 or more words (17,493 words)**. The long straight runs at
`0x25558`-`0x28005` decode as `??? (COMPUTE)` filler - the walk enters one of them through
a table entry - and are not code; nothing below is taken from them.

### 67.1 Entry points

| address | what the dump shows |
|---|---|
| `0x20040` | the loader's jump target (§12). Startup: `MODE1 = 0x78`, `IRPTL = 0`, all 16 `L` registers cleared, `M0`-`M5` = 0,1,2,3,-1,-2, `M8 = 0`, `M9 = 1`, `MODE1 = 0x1000`, `I5 = 0x30`, `I6 = 0x28263`, `I7 = 0x28220`; the DAG setup repeats at `0x2005D`-`0x20077` and `MRF = MRB = 0` |
| `0x20078`-`0x20083` | `MR0F = 0x283C8`, then DSP private RAM filled: 0x200 words of `0x29E0F` at `0x1400000`, then 0xE00 words of `0x01401000` at `0x1400200`, i.e. `0x1400000`-`0x1401FFF` |
| `0x20084`-`0x20092` | clears `0x29DF0` (0x1F words) and `0x29BEC` (0x78 words), then rewrites three bootstrap words - `PM(0x20016)` <- `PM(0x20095)`, `PM(0x20017)` <- `PM(0x20096)`, `PM(0x2001C)` <- `PM(0x20097)` - and `RTI`. The application patches the loader that loaded it |
| `0x200AA`-`0x29C..` | the 180 handler starts the dispatch table names |
| `0x20093`-`0x20095` | toggles USTAT1 bit 7 (`BIT TOGGLE USTAT1 0x80`), stores USTAT1 to `0x3400000` and loops on `0x20092`: this is the mailbox byte the PPC's poll reads (§12), not a host write |
| `0x20096`-`0x20098` | `RTI`, then `JUMP 0x20098`: posts `0x14` to `0x3400001` and raises `IRPTL` bit 17 |

The in-range values past index `0x110` - `0x29DF0`, `0x29E02`, `0x29E0B`, `0x25558` and the
rest - are not broken entries: from `0x111` the block holds 32-bit data (`0x00000006`,
`0x00000001`, `0x02480022`, `0x000083A3`, `0x00029DF0`, `0x00020000`), which handlers read
with the same `DM(0x28283, I0)` form. Only entries `0x00`-`0x110` are handler addresses
(probe228, 67.2).

### 67.2 The dispatcher, measured (probe228)

`dsp-map.py` lists 13 instructions of the form `I14 = DM(0x00028283, I0)` and 381 sites
with `JUMP (M8, I14)`. probe228 sampled `:dsp1`'s register file every frame over 480-630
and traced it over frames 605-620, which settles what they do:

- the index is loaded into `I0` from the packet immediately before the read:
  `0x2081C: I0 = R14`, with `R14` read at `0x2080B: R14 = DM(I4, M1)`, and
  `0x20CDA: I0 = R3`, with `R3` read at `0x20CD9`. `I0` is reused all over the program as
  a data pointer, so its value at a frame boundary (`0x02480058`, `0x026xxxxx`,
  `0x00400002`) says nothing about the dispatch;
- at the read, the 32-bit destination receives bits **47..16** of the 48-bit word at
  `0x28283 + I0`. The idle leftover is `I14 = 0x000200AA`, and entry `#0x00` (`0x28283`)
  is `0x000200AA42A2`; the sample at `PC = 0x20815`, inside handler `0x207F6` at frames
  609-614, is `I14 = 0x000207F6` with `R14 = 0x42`, and entry `#0x42` (`0x282C5`) is
  `0x000207F64311`;
- the jump is a delayed branch with **two** delay slots: the trace shows
  `0x2011F: JUMP (M8, I14) (DB)`, then `0x20120`, `0x20121`, and only then the target;
- over frames 605-620 the trace holds **141 dispatches at 6 sites, and every one lands on
  the high word of a table entry - 141 of 141 resolve to a unique index**:

| site | target | dispatches | entry |
|---|---|---|---|
| `0x20822` | `0x207F6` | 78 | `#0x42` |
| `0x20CDE` | `0x20CBF` | 45 | `#0x62` |
| `0x200A7` | `0x20122` | 4 | `#0x02` |
| `0x20127` | `0x2012A` | 4 | `#0x03` |
| `0x2015F` | `0x2010F` | 4 | `#0x01` |
| `0x2011F` | `0x200AA`, `0x20CBF`, `0x207F6` | 2, 1, 1 | `#0x00`, `#0x62`, `#0x42` |
| `0x20CDE` | `0x200AA` | 1 | `#0x00` |
| `0x20822` | `0x200AA` | 1 | `#0x00` |

One site (`0x2011F`) takes three different targets inside the same window, so the read is
dynamic and the index really does come from the packet.

So §67's inference is confirmed, with two corrections. The address sits in bits 47..16 - a
32-bit high half, the `PX2` half of a 48-bit word - not 39..16, and the block is not a
512-entry table: **entries `0x00`-`0x110` (273) hold handler addresses and everything from
`0x111` is 32-bit data** that handlers read with the same indexed form
(`0x20CCD: R2 = DM(0x000282EF, I0)`, base `0x28283` + `0x6C`). The low 16 bits of a
dispatch entry (`0x42A2` at `#0x00`, `0x4311` at `#0x42`, `0xC257`, `0xC419`, `0x3BD6`,
`0xC425`) are not touched by the jump and do not match the target's first instruction word;
what they are is not established.

What is also not established: `I0` at the dispatch instruction itself was never sampled - a
frame boundary rarely lands there - so the index is established from the packet word that
loads it (`R14 = 0x42` three instructions before one dispatch) and from the recovered entry
index agreeing, 141 times through the trace. `bpset` and `-debugscript` do not fire on this
build (probe161; a `bpset` whose action saves a state left no file), so the register file is
only readable at frame boundaries.

### 67.3 The synchronisation helper at `0x200D6`

Called at the head of most handlers, and it is where the frame-level handshake lives:

- `0x200D6`-`0x200D8` poll `DM(0x37)` bits 6-7 (`FEXT R7 BY 6:2`) until they are zero -
  the channel-6 DMA status the same code arms at `0x20BEB`-`0x20BF0`;
- it writes `0xEEE1`, `0xEEE2`, `0xEEE3`, `0xEEE4`, `0xEEE5` in turn to shared `0x407FF2`,
  a marker sequence a host-side trace can see;
- `0x200DB` waits for `IRPTL` bit 17 (`0x20000`);
- `0x200DD`-`0x200E1` store `R1` (loaded as `DM(I6, M0)`, `I6 = 0x28263`) to BAR offset
  `0x80048` five times;
- `0x200E6`-`0x200EA` are five `IF FLAG0_IN` self-jumps: a wait on the `FLAG0` input pin;
- `0x200ED`-`0x20106` post `0x34` to `0x3400001`, then poll BAR offset `0x80000` (the
  Voodoo status register through the bridge's `^ 0x80000`) until
  `(v & 0x0FFFF3BF) == 0x0FFFF03F`, five passes, saving the halves to shared
  `0x407FF0`/`0x407FF1`; then post `0x14`, write `0xEEE5`, `RTS`.

The mask and value are measured: bits 0-5 must all be set, bits 7-9 must be clear, and bit
6, bit 10 and above are ignored - which is consistent with probe226 finding bit 10 to be
the one that varies. What each of those status bits means is not established.

### 67.4 Shared RAM (the host's `0x78000000`)

**Reads** dominate: `I4 = 0x00400000` in the prologue and at `0x20098`, and the scan counts
888 sites that touch shared RAM, nearly all of them packet reads as `DM(I4, M1)`
(`M1 = 1`). The slices differ per handler: `0x2012A` reads
16-bit halves and converts to float, `0x20162`/`0x20177`/`0x201BE`/`0x20262` assemble
32-bit values from two halfwords, `0x2018A` splits a packed word by `FEXT R12 BY 3:2` and
`BY 5:11`, and `0x20784`-`0x207F4` take one 32-bit value per register write.

**Writes**, in the inner loop only: `0x200AA`'s routine packs four words read from BAR
`0x80053` upward into `0x400012`-`0x40001F` and stores `R2` at `0x400010`; the same routine
and the helper write the sentinels `0xEEE0`-`0xEEE6` to `0x407FF2` and the two halves of
the status word to `0x407FF0`/`0x407FF1`; `0x20BCC`'s routine writes rows of VRAM into
`0x404000`+ (`I1 = 0x00404000`, two stores per iteration, row stride `0x200`). `0x20BD5`,
`0x20E1D` and `0x20E37` read `0x404000` back, so that area is a working buffer.

### 67.5 The Voodoo aperture `0x2400000`-`0x27FFFFF`

**Register writes, `0x2400000`-`0x247FFFF` (24 sites in the reached set, offsets
0x41-0x59).** Every value is
assembled from the packet (two halfwords into a 32-bit word) unless noted:

| site | offset | value |
|---|---|---|
| `0x2011B` / `0x20121` | `0x44` | `R3` / `R4` |
| `0x2011C` | `0x52` | `R1` |
| `0x2011D`, `0x20120` | `0x4C` | `R2`, `R11` |
| `0x2011E` | `0x49` | `R11` |
| `0x20128` | `0x4A` | `R1` |
| `0x2015D` / `0x20161` | `0x46` / `0x47` | `R0` |
| `0x2078C` | `0x51` | `R1` |
| `0x20796` | `0x52` | `R1` |
| `0x207A0` | `0x4D` | `R1` |
| `0x207AA` / `0x207B3` | `0x41` / `0x42` | `R1` |
| `0x207BD` | `0x4B` | `R1` |
| `0x207C6`, `0x207CD` | `0x58`, `0x59` | `R1` via `I1 = 0x02400058`, `M1 = 1` |
| `0x207D6` | `0x43` | `R1` |
| `0x207E0` | `0x44` | `R1` |
| `0x207EA` | `0x4C` | `R1` |
| `0x207F4` | `0x50` | `R1` |
| `0x21EA9`, `0x21F21`, `0x21F93` | `0x52` | `R13` |

**`0x2480000`-`0x24FFFFF` (128 sites).** The status poll is `0x200F1`-`0x20109` (mask and
value in 67.3); `0x200DD` writes offset `0x80048`; `0x20801`-`0x20803`, `0x208C1`-`0x208C3`
and `0x208F7`-`0x208F9` write `R11`/`R12`/`R13` to `DM(0xC0..0xC3, I1)` with
`I1 = 0x02480200` or `0x02480400`, i.e. `0x24802C0`-`0x24802C3` or `0x24804C0`-`0x24804C3` -
a three-word record in two buffers 0x200 apart. `0x209AC`-`0x209AF`, `0x20996`, `0x209A0`,
`0x21D1A`-`0x21E2C` write `0x24802C0`/`0x24802C1`/`0x24802C2`/`0x24802C3`/`0x24804C2`
directly; `0x20B28`, `0x20B61`, `0x20B7E`, `0x20BC5` write `0x248014C`; bases
`0x2480200`/`0x2480400`/`0x24802C9`/`0x24802D5`/`0x24802CD`/`0x24804C9`/`0x24804D5`/
`0x24804CD` are loaded at `0x207F6`-`0x2097F`, and the writes through them are
`0x20977` `DM(I1, M1)`, `0x2098A` `DM(M6, I1)`, `0x20B93` `DM(I1, M0)`, `0x20BBB`
`DM(I1, M4)`; `0x24A23`-`0x24A27` and `0x24ABD`-`0x24ABF` write `0x2480034`-`0x248003F`.
Three more `0x2400052` writes exist in the image at `0x24A2F`, `0x24ACE` and `0x24AF2`,
outside the reached set.

**Framebuffer `0x2500000`+ (4 sites).** Bases only: `R10 = 0x02500000` at `0x208CC`,
`R4 = 0x02500000` at `0x20B33`/`0x20B89`, `R7 = 0x02500000` at `0x20BD1`. Every access
through them is indexed with a stride taken from the packet, so the rows are not statically
fixed; `0x20BD1`-`0x20BDD` builds `R7 + packet fields` and copies with a row stride of
`0x200` into shared `0x404000`.

**CG ROM `0x3600000` (1 site).** `0x20806` loads `R2 = 0x03600000` and `0x20807` adds a
packet field; that is the source of the upload loop at `0x20813`-`0x2081B` (`LCNTR = R3`
rows, `M7 = 0x80`, `DM(I0, M6) = R1` into `0x2480200`/`0x2480400`). The helper `0x20886`
reads BAR `0x80000` again inside that loop.

### 67.6 What it amounts to per frame

With the runtime anchors already recorded - probe61 (`I0` reaches `0x2480000` and takes 194
distinct values inside the aperture; `I4` walks shared RAM), probe150/159 (`PC` alternates
`0x2003C` idle with `0x20287`/`0x20293` in frames 505-517, a 2D copy loop in range
`0x20262`-`0x202A1`) - the static picture is: the PPC fills a packet in shared RAM and
posts comm/mailbox; the DSP runs the helper's status wait and marker sequence, walks the
packet with `I4`, turns it into register writes at `0x2400041`-`0x2400059` and into VRAM
writes at `0x24802C0`/`0x24804C0`, uploads a bitmap from the banked CG ROM into
`0x2480200`/`0x2480400` with a 0x80-word stride, copies VRAM rows into shared `0x404000`
for the host to read, and arms DMA channel 6 with `DM(0x45) = I4` (external index = the
shared-RAM pointer) and `DM(0x40) = R1`, polling `DM(0x37)` bit 6 for completion.

Not established here: what each of the 25 register offsets does in the Voodoo, how much of
this runs per frame rather than on command, and the meaning of the `0x0FFFF03F` status
mask.

### 67.7 Limits of this map

- It is reachability-based: 17,623 of 65,536 words. Code reached only through a table
  entry whose `I0` comes from the packet is in; code behind a computed transfer this scan
  does not model may be out.
- Pointer traffic is attributed by linear register tracking, so a base loaded from a
  register (`I0 = R14`) is invisible and shows up as the last immediate seen in that
  register - the rows whose "base" is `0x2480053` at a dispatch site are that artifact, not
  reads of `0x2480053`.
- the block after entry `0x110` is data, not dispatch entries; 3 aperture writes (`0x24A2F`,
  `0x24ACE`, `0x24AF2`) lie outside the reached set.
- Re-derive with `tools/mame0289/dsp-map.py` (commands in its docstring); the dump and the
  disassembly text stay local.
- Probe run logs (`tools/mame0289/run*.log`) stay local too, and are gitignored: where a section
  names one - `run78.log`, `run102.log`, `run113.log`-`run115.log`, `run126.log`, `run131.log` -
  that is a file on the machine that ran MAME, not something in this repository. The probe script
  that prints it is committed.

## 68. The command packet in shared RAM (probe229)

67.2 established that the dispatch index is a packet word, not a register. probe229 reads that
packet back out of `:dsp1`'s data space while the tile handler `0x207F6` is running, so the
layout below is the data the DSP actually consumes, checked field by field against the
registers it derives from that data.

### 68.1 The block, and when it is walked

The packet starts at `0x00400000` and is addressed one 16-bit half per address: `read_u16`
at successive addresses returns exactly the words the handler's `DM(I4, M1)` reads, while
`read_u32` returns the same half in each successive address. Each probe frame therefore dumps
both views.

- `0x20098` is the only place that loads the pointer: `I4 = 0x00400000`, then
  `0x200A0: R0 = DM(I4, M1)` - **word 0 is the index of the first handler**.
- `0x20098` is the target of interrupt vector `0x2001C`, patched at `0x20091` from the word
  at `0x20097` (`JUMP (0x00020098)`); vectors `0x20016` and `0x20017` receive
  `JUMP 0x20092` and `RTI`.
- between walks the DSP idles at `0x2003B: IDLE` / `0x2003C: JUMP (0x0002003B)` and keeps the
  pointer's end value: frames 605-606 read `I4 = 0x0040234E`, frames 607-608 `0x00402E19`.
- a walk is not restarted at a frame boundary. Frames 609-614 all sit in the copy loop
  (`PC = 0x20815`) with the pointer at `0x400073`, `0x4000D5`, `0x400153`, `0x400233`,
  `0x4002B1`, `0x400383` - one walk advancing across those frames.

### 68.2 Records: arguments, then the next index

Word 0 is an index. A handler then reads its arguments from the same pointer, and **its last
read is the next index**. In the tile handler that is `0x2080B`:
`R0 = FEXT R0 BY 8:8, R14 = DM(I4, M1)`, then `0x2081C: I0 = R14` and
`0x2081F: I14 = DM(0x00028283, I0)`. So the block is a linear list of records, each ending
with the next record's handler, and the pointer advances by exactly one record per dispatch.
That is what the samples show: `I4 - 0x11` is an exact multiple of 14 for frames 609-614.

### 68.3 A walk's prefix, measured

The first 17 words are identical at frames 609-614 and decode as four hops:

| words | index | handler | record |
|---|---|---|---|
| 0 | `0x0002` | `0x20122` | a hop: reads the next index (`0x400001 = 0x0003`) and writes 0 to the Voodoo word `0x240004A` in the jump's delay slot |
| 1 | `0x0003` | `0x2012A` | 7 words: `0x0100`, `0x00C0`, `0x0100`, `0x00C0`, `0xFE45`, `0xFE45`, next = `0x0001` |
| 2-8 | | | `0x2400046` from `(M6 + I1)` and `(M6 - I1)`, `0x2400047` from `(M7 + I2)` and `(M7 - I2)`, with `M6 = w0 = 256`, `I1 = w2 = 256`, `M7 = w1 = 192`, `I2 = w3 = 192`; the `-443` pair feeds the projection state at `0x28220` |
| 9-0x10 | `0x0001` | `0x2010F` | 8 words: writes `0x2400044`, `0x2400052`, `0x240004C`, `0x2400049`, then overwrites `0x240004C` with 0 and `0x2400044` with its third value in the jump's delay slots, next = `0x0042` |
| 0x11- | `0x0042` | `0x207F6` | 14-word tile records, each ending `0x0042`, so the handler re-dispatches itself |

`0x200A0` consumes word 0, so the first handler starts reading at word 1 and the prefix ends
at word `0x10`, which is the index `0x2010F` reads last. 17 + 14k matches every pointer
sample: `0x73 = 17 + 14*7`, `0xD5 = 17 + 14*14`, `0x153 = 17 + 14*23`, `0x233 = 17 + 14*39`,
`0x2B1 = 17 + 14*48`, `0x383 = 17 + 14*63`.

The `0x2012A` pair pattern is consistent with a 512x384 clip window (256 + 256, 192 + 192 -
the game's screen size), but the `FEXT`/`OR LSHIFT` composition at `0x2015B`-`0x20161` was
not traced bit by bit, so that is an inference from the inputs, not a measured register
value.

### 68.4 The tile record: index `0x42`, handler `0x207F6`

Fourteen words, read in order by `0x207F9`-`0x2080B`. Pairs are stored high half first: the
`R11 = R11 OR LSHIFT R0 BY 16` composition makes the first read of a pair bits 31..16.

| offset | width | use in the handler | destination |
|---|---|---|---|
| 0-1 | 32 | first parameter, `R11` | `0x24802C0` (`DM(0xC0, I1)` with `I1 = 0x2480200`) |
| 2-3 | 32 | second parameter, `R12` | `0x24802C1` |
| 4-5 | 32 | third parameter, `R13`; `(value - 1) != 0` also selects the bit-unpacking copy path at `0x20823` instead of the byte copy at `0x20811` | `0x24802C3` |
| 6-7 | 32 | CG ROM source offset: `I2 = 0x03600000 + value` (`0x20807`) | source of the copy |
| 8-9 | 32 | VRAM destination: `I1 = R2` (`0x20811`), rows step by `M7 = 0x80` | destination of the copy |
| 10 | low byte | pixel stride `M6`, used as `DM(I0, M6)` per pixel | |
| 11 | low byte | width - 1: the outer loop count is `R3 = value + 1` | |
| 11 | high byte | height: the inner loop count `R0` | |
| 12 | 16 | format selector `R13`; 0 takes the byte path | |
| 13 | 16 | next index `R14`; `0x0042` re-enters this handler | |

One record, from the frame-611 dump, at `0x40011B`:

```
0000 0A00 | 0030 0104 | 0007 9000 | 000B 456A | 0260 8000 | 0001 | 403F | 0000 | 0042
```

which reads: source `0x03600000 + 0x000B456A`, destination `0x02608000`, stride 1, 64 wide
(`0x3F + 1`) by 64 high (`0x40`), format 0, next index `0x42`. The registers sampled at that
frame agree field by field: `R2 = 0x02608000` (destination), `M6 = 1` (stride), `R13 = 0`
(format), `R14 = 0x42` (index), `I2 = 0x036B68AA` (a source offset already advanced), and
`I4 = 0x400233` is that record's end plus one.

The next record at `0x400129` is `0x000B556A` / `0x02618000` / stride 1 / 32x16 / format 0 /
index `0x42`, and the frame-610 sample was executing it (`R2 = 0x02610000`,
`I2 = 0x036B170A`).

In every tile record in these dumps the first parameter is `0x00000A00`, the second is either
`0x00000208` or `0x00300104`, and the third varies in the `0x33000`-`0x77000` range - another
offset in the same window the copy reads. What the hardware does with those three values is
not established; the record supplies them, and that is all this section claims.

### 68.5 How a walk ends

A record whose index is `0` dispatches to `0x200AA`: it writes `0xEEE0` to the mailbox word
`0x407FF2`, calls the synchronisation helper, reads eight words back from `0x2480053` into
`0x400012` (plus one status word to `0x400010`) and returns with `RTI` at `0x200D3`, so the
walk ends and the DSP returns to the `IDLE` loop. Between walks the mailbox reads
`0x407FF0`/`0x407FF1` = `0x0FFFF03F`, `0x0FFFF07F`, `0x0FFFF43F` or `0x0FFFF47F` (the last
status word the helper read from `0x2480000`) and `0x407FF2 = 0xEEE6`.

Those reply writes land at `0x400010`-`0x400033`, inside the list area, so a walk that
reaches the idle handler overwrites part of the block. That does not corrupt the next walk
only if the host rebuilds the list each time, which is inferred from the addresses, not yet
from watching the host write it.

### 68.6 What this does not settle

- The three parameters written to `0x24802C0`/`C1`/`C3` are values, not meanings.
- Whether a walk starts on the frame interrupt alone: the vector `0x2001C` carries the
  restart, but frames 605-606 sit in `IDLE` with the pointer unchanged, so no new walk began
  on those frame boundaries.
- The 17-word prefix is the same at all six dumped frames; whether the host ever sends a
  different one is not measured.
- The `0x2010F` record's four 32-bit values are recorded only by destination.

## 69. The host half: the guest code that writes the list at `0x400000`

§68 mapped the reader. This section names the PowerPC routines that write the same bytes, and
proves them by running those routines in the engine and comparing the result with the DSP's own
dump. The chain, measured end to end:

```
frame interrupt
  0x80008F78 / 0x80009050   cursor := 0x78000000
  0x800020A8               prefix word 0   = 0x0002
  0x8000F908               prefix words 1-7
  0x80008F9C               prefix words 8-15
  0x8007E134 / 0x8007E344  texture streamer: per set entry
    0x80007530             packed parameter split            (the 0x42 wrapper)
      0x80006CA8           14-halfword tile record, cursor += 0x1C
```

### 69.1 The probe dump's addresses are mislabelled: read rows, not labels

`probe229.lua`'s `dump()` writes eight halfwords per line but advances the printed label by eight
*bytes* (lines 82-85), so from the second line on the label is wrong while the content is
contiguous: 16 bytes per u16 row, 32 bytes per u32 row. Read as rows, the frame-611 head is:

| bytes | content |
|---|---|
| `0x400000`-`0x40001F` | `0002 0003 0100 00C0 0100 00C0 FE45 FE45 0001 0000 0000 FFFF 0003 467B 0003 467B` |
| `0x400020`- | `0042` then thirteen halfwords, at stride `0x1C` |

The first tile index is at `0x400020`, not `0x400010`, and the records step `0x40003C`,
`0x400058`, `0x400074`, ... This is consistent with §68 (its "word `0x10`" is byte `0x20`, and
its 17-word prefix counts the first index word), and it corrects the address printed in §68.4:
the record whose index is `0x0042` is at `0x40011A`, not `0x40011B`.

### 69.2 The prefix: four writers, word for word

The write cursor is the channel's: `[[r2+8]]` is a channel block, `[channel+0x18]` its list
cursor, `[channel+0x10]` the source-path word the record header derives from.

| halfword | value | writer |
|---|---|---|
| 0 | `0x0002` | `0x800020A8` |
| 1-7 | `0003 0100 00C0 0100 00C0 FE45 FE45` | `0x8000F908`, called from `0x800020C8` |
| 8-15 | `0001 0000 0000 FFFF 0003 467B 0003 467B` | `0x80008F9C` |

- **Word 0.** `0x800020A4` `li r7,2`; `0x800020A8` `lwz r3,0x18(r4)` (the cursor), `addic
  r6,r3,2`, `stw r6,0x18(r4)`, `sth r7,0(r3)`. One halfword, cursor `+2`.
- **Words 1-7.** `0x8000F908` takes `lwz r3,0x18(r4)` as the cursor and, when `[[r2+4]+0x3C]` is
  zero, stores `0x0003` (`r6=3`), `0x0100` at `+2`/`+6`, `0x00C0` at `+4`/`+8` and `0xFE45` (from
  `lis r0,1` / `addic r0,r0,-0x1BB`) at `+0xA`/`+0xC`, ending with `addic r5,r3,0xE` / `stw
  r5,0x18(r4)` (`0x8000F948`-`0x8000F958`). The other arm at `0x8000F964` writes `0x01BB` where
  this one writes `0xFE45`; the dumped frames take the zero arm.
- **Words 8-15.** `0x80008F9C`: `sth r6,0(r8)` = `0x0001`, `0x0000` twice (`r3=0`), `0xFFFF` at
  `+6`, then `r11 = ([channel+0x10] & ~0x600) | 0x600` — `0x80008FD0` `rlwinm r11,r0,0,0x17,0x14`
  with `0x80008FE0`/`0x80008FF4` `ori 0x400`/`ori 0x200` on the two compare results — which is
  `0x3467B` for the dumped `[channel+0x10] = 0x3467B`. It is stored high halfword at `+8` and
  `+0xC` and low halfword at `+0xA` and `+0xE` (`0x8000901C`-`0x80009030`), leaving the cursor at
  `+0x10`.

The area starts at `0x78000000` because two helpers move the cursor there: `0x80008F78` (`lis
r0,0x7800` / `stw r0,0x18(r3)`) and `0x80009050`, which also clears the word at the old cursor
(`sth r0,0(r6)`) before `stw r4,0x18(r3)` with `r4 = 0x78000000`. That is the same cursor the
record emitter advances, so prefix and records are one buffer written by one cursor, which is why
§68's reply writes land on top of it.

### 69.3 The tile records: `0x8007E134` → `0x80007530` → `0x80006CA8`

The streamer is the frame-time texture uploader. Its state is `[[r2+0x96C]] = 0x803E5E2C`
(`0x8007E13C`); `[r29+0xB8]` is a set index, `[r29+0xF4]` the current 12-byte entry, and
`r31 = [r29 + 0x4C + 4*[r29+0xB8]]` a per-slot byte offset added to the destination. Its loop:

```
0x8007E190  lwz r3, 0xf4(r29)      ; current entry
0x8007E194  lwz r3, 0(r3)          ; its src word
0x8007E198  cmpwi r3, -1           ; 0xFFFFFFFF ends the set
0x8007E1A4  bl  0x80008F50         ; free space = 0x78010000 - cursor
0x8007E1A8  cmplw r3, r30          ; must be >= 0x9800 (0x10000 - 0x6800)
0x8007E1B4  lwz r3, 0xf4(r29)
0x8007E1B8  lwz r4, 4(r3)          ; dst
0x8007E1BC  lwz r5, 8(r3)          ; param
0x8007E1C0  addc r4, r4, r31       ; dst + slot offset
0x8007E1C4  lwz r3, 0(r3)          ; src
0x8007E1C8  bl  0x80007530
0x8007E1D0  addic r3, r3, 0xC      ; next entry
0x8007E1D4  stw  r3, 0xf4(r29)
```

so the three arguments are exactly the entry's three words in order. A second copy of the same
loop at `0x8007E344` makes the identical call at `0x8007E3BC` and waits for the mailbox
(`0x800090A8`) after the set; it is called from `0x8007DCC4` and `0x8007EA70`. The first copy is
called once, from `0x8007EAE4`. `0x8000C30C` is called three times per iteration (before the free
space check, before the emit and after it); it has no catalogue entry and its purpose is not
established.

`0x80007530` splits the packed parameter (`r7=(p>>1)&3`, `r8=p&7`, `r9=(p>>4)&0xF`,
`r10=(p>>8)&0xF`, stack `=(p>>3)&3`) and calls the command emitter `0x80006CA8` by way of
`0x80007578`. The emitter writes the record through `[channel+0x18]` and returns with the cursor
`0x1C` further on (161 instructions for one record, measured), so the next record's `0x0042` lands
immediately after the fourteen halfwords. That is why §68.4 sees a next index of `0x0042` at the
end of the fourteen words it reads: the word belongs to the following record, and the emitter's own
thirteenth field is `0`.

The same emitter writes the `0x44` and `0x46` commands (its other live callers are `0x80007408`
and `0x800074C0`), and three `0x42` wrappers at `0x80008C44`, `0x80008D00` and `0x80008DB8` have
no caller and no pointer anywhere in the 4 MB image, so they are dead code in this build.

### 69.4 The arguments are the texture set table at `0x80208D20`

The set pointer array is `[[r2+0x990]] = 0x80204838`, indexed by `[r29+0xB8]`; entry 26 of it is
`0x80208D20`, the set the dumped records come from. Its entries are twelve bytes `[src, dst,
param]`, fifty of them, terminated by `0xFFFFFFFF` at entry 50 (so the set spans `0x80208D20` to
`0x80208E77`, and a full list would run `0x400020`-`0x400598`). The first eight:

| entry | src | dst | param |
|---|---|---|---|
| 0 | `000A854A` | `001C0000` | `0000A200` |
| 1 | `000A8D4A` | `001C0000` | `0000A280` |
| 2 | `000A954A` | `001C2000` | `0000A200` |
| 3 | `000A9D4A` | `001C2000` | `0000A184` |
| 4 | `000AAD4A` | `001C4000` | `0000A104` |
| 5 | `000ABD4A` | `001C6000` | `0000A280` |
| 6 | `000AC54A` | `001C8000` | `0000A104` |
| 7 | `000AD54A` | `001C8000` | `0000A184` |

and these are the first eight records' sources and destinations in order, which is the source
column matching the measured `+0x8` field that §68 already noted without a writer for.

### 69.5 The proof: the guest code, run, reproduces the dump

Loading the same 4 MB image into the engine and calling the wrapper with one table entry's three
words emits that entry's record. One record is 161 instructions and the stop condition is the
return through `LR`:

```js
const bus = new Bus({ ram: readFileSync('tools/mame0289/dumps/ram.bin'), nvram: null, ready: true, prgrom: null });
const cpu = new PPC403(bus);
bus.write32(0x80247AA4 + 8, 0x80250350);        // [r2+8] -> channel block
bus.write32(0x80250350, 0x8025030C);             // [channel] -> descriptor
bus.write32(0x8025030C + 0x10, 0x0003467B);      // [channel+0x10]
bus.write32(0x8025030C + 0x18, 0x78000000);      // cursor
cpu.setR(1, 0x803FFF00); cpu.setR(2, 0x80247AA4);
cpu.setR(3, 0x000A854A); cpu.setR(4, 0x001C0000); cpu.setR(5, 0x0000A200);
cpu.pc = 0x80007530; cpu.lr = 0xDEADBEEF;
while (cpu.pc !== 0xDEADBEEF) cpu.step();        // read 28 bytes at 0x78000000
```

Results, against `p229-f0611.txt`:

| entry | emitted halfwords `0x0042` + 13 | dump |
|---|---|---|
| 0 | `0042 0000 0A00 0000 0208 0003 3000 000A 854A 0261 0000 0001 203F 0000` | `0x400020`, identical |
| 3 | `0042 0000 0A00 0030 0104 0007 6400 000A 9D4A 0260 8000 0001 403F 0000` | `0x400074`, identical |

All eight head records and all eight records inside the dump's second window reproduce exactly.
Sixteen of the set's fifty entries emit a record that appears verbatim in the dumped bytes; the
other thirty-four fall outside the two windows the probe dumped (`0x400000`-`0x400080` and
`0x400113`-`0x400193`), and no record inside those windows is left unexplained. The emitted field
mapping, from the runs rather than from reading the instructions:

| halfwords | field | entry-0 value | §68.4 row |
|---|---|---|---|
| 1-2 | first parameter | `0000 0A00` | 0-1 |
| 3-4 | second parameter | `0000 0208` | 2-3 |
| 5-6 | third parameter | `0003 3000` | 4-5 |
| 7-8 | CG ROM source | `000A 854A` | 6-7 |
| 9-10 | VRAM destination | `0261 0000` | 8-9 |
| 11 | pixel stride | `0001` | 10 |
| 12 | width/height | `203F` | 11 |
| 13 | format | `0000` | 12 |

The values follow the packed `param` directly: `0xA200` gives `0x0A00`/`0x0208`/`0x3000` with
destination `0x02610000` and 32x32; `0xA184` gives `0x0A00`/`0x0030`+`0x0104`/`0x6400` with
destination `0x02608000` and 64x64. What those bit fields *mean* is still not established; the
inputs are the table's words and the outputs are the record's.

### 69.6 What this settles, and what it does not

Settled, byte for byte against the DSP's dump: the four prefix writers and their words; the record
emitter and the wrapper that feeds it; the table the arguments come from; the stride and the
cursor. Both ends of the packet chain are now mapped: `0x8007E134`/`0x8007E344` write what
`0x207F6` reads.

Not settled:

- Which of the two streamer copies produced frame 611. Both pass the same three words; only
  `0x8007E344` has callers.
- The per-slot destination offset `r31`: it was zero for every fitted record (the fit used the
  table's `dst` unchanged). §69.7 shows the appender arms that always append zero and the pair
  tables that supply nonzero offsets, but no dumped record exercises one.
- `0x8000C30C`, called around each emit: no catalogue entry, purpose unknown.
- How often the streamer runs, and whether the whole list is rebuilt every frame. §63/§66's write
traps on `0x78000000` counted nothing, so the frame-to-frame order of these writes is inferred
  from the code, not observed.
- The meaning of the record's three parameters, and of the prefix constants `0x0002`, `0xFE45`
  (`0x10000-0x1BB`) and `0x3467B`.
- §68's walk pointers reach record 63, beyond this set's fifty entries. The second set is fitted
  in §69.7: set 7 (`0x80207D18`, twenty-nine entries) follows set 26, and the order between them
  comes from a halfword sequence at `[r29+0x14]`.

### 69.7 The other set, and the sequence that chains sets

§69.5 fitted set 26 only, because that set's fifty records fill `0x400020`-`0x400593`. Records
50 and beyond come from a second set, and a dump-by-dump match names it: set **7**
(`0x80207D18`, twenty-nine entries, terminator at entry 29, spanning `0x80207D18`-`0x80207E73`).
Set 8 holds the same pointer, so the identity of a set is its index in `[[r2+0x990]]`, not the
table address.

| entry | src | dst | param | record |
|---|---|---|---|---|
| 0 | `00000000` | `001F6000` | `00002300` | 50 |
| 1 | `00000100` | `001F6000` | `00002380` | 51 |
| 2 | `00000200` | `001F6400` | `00002300` | 52 |
| 3 | `00000300` | `001F6400` | `00002380` | 53 |
| ... | | | | |
| 28 | `00001B20` | `001F9480` | `00002380` | 78 |
| 29 | `FFFFFFFF` | `FFFFFFFF` | `FFFFFFFF` | terminator |

The records are only half the list: 50 + 29 = 79 records, i.e. `0x400020` + 79 * `0x1C` =
`0x4008C4`, so the frame-611 list occupies `0x400000`-`0x4008C3`. §68's pointer sample at that
frame (`I4 = 0x400383`) is 63 records in, which is why it runs past fifty and stops well short of
seventy-nine.

**The dump's coverage of the list.** `probe229` writes an 0x80-word head window and an
`I4 ± 0x40` window per dumped frame, and each DSP word is two host bytes, so the six frames cover
`0x400000`-`0x400325`, `0x4003E6`-`0x4005E1` and `0x400686`-`0x400785`: 52 of the 79 records fall
entirely inside those ranges. Records 27-34 and 52-58 cross the two gaps and 67-78 run off the end
of the last window, so 27 record positions are not complete in these files at all.

**How the sets are chained.** Copy 1 of the streamer, `0x8007E134`, does not stop at the first
set's terminator. After the last entry it advances a halfword sequence held at `[r29+0x14]`, where
`r29 = [[r2+0x96C]] = 0x803E5E2C`:

```
0x8007E1EC  lha  r3, 0xb8(r29)      ; index into the sequence
0x8007E1F0  addic r5, r3, 1
0x8007E1F4  extsh r4, r5
0x8007E1F8  addc r3, r4, r4         ; 2*index: halfwords
0x8007E1FC  lhax r3, r28, r3        ; sequence[index+1], r28 = r29+0x14
0x8007E200  sth  r5, 0xb8(r29)      ; index = index+1
0x8007E204  cmpwi r3, -1            ; 0xFFFF ends the sequence
0x8007E214  lwzx r3, r26, r3*4      ; [[r2+0x990]][index] -> set table
0x8007E218  lwzx r31, r27, r4       ; [r29+0x4C + 4*index] -> per-slot offset
0x8007E21C  stw  r3, 0xf4(r29)      ; entry pointer := that set's first entry
0x8007E220  stw  r31, 0xf8(r29)
0x8007E228  b    0x8007E190         ; walk the new set's entries
```

`0x8007E244` is the end of the sequence: it zeroes `[r29+0xB8]` and writes `0xFFFF` to
`[r29+0x14]`, poisoning the sequence so a later call finds nothing. The halfword terminator is
why the compare is against `-1`: `lhax` sign-extends `0xFFFF`.

Copy 2, `0x8007E344`, has no such loop: it walks `[r30+0xF4]` once to its terminator and returns
1, using the fixed `[r30+0xF8]` offset. Only the copy with the single caller (`0x8007EAE4`)
chains sets.

**Who fills the sequence.** `0x8007E4E0` appends one set per call, dispatched on the halfword
`[record+2]` masked to 0-13 through the word table `0x800AC8A0` (offsets from base
`0x8007DA6C`), with the record in `r3`:

| type | arm | set index | offset |
|---|---|---|---|
| 0 | `0x8007E520` | `lha r5,[record+4]` | 0 |
| 1 | `0x8007E528` | `extsb` of `[state+0xB5]` (`state = [r2+44]`), used only when `[record+4] == 8`, `[channel+0x51] == 4` and that byte is 0; otherwise `3` | 0 |
| 6 | `0x8007E56C` | pair `[lha record+4]` of `0x80204420` | second word of that pair |
| 7 | `0x8007E58C` | pair `[lha record+4]` of `0x802043E0` | second word of that pair |
| 10-12 | `0x8007E5AC`, `0x8007E5C8`, `0x8007E5E4` | return value of `0x8007DE80`, `0x8007DDEC`, `0x8007DD58` | `[r1+68]` |
| 13 | `0x8007E600` | `0x26` | `lis r3,1` = `0x10000`, or `0x80000` |

and it commits at `0x8007E650` `sth r5,[r4+20]` (sequence), `0x8007E660` `stw r0,[r4+76]`
(per-slot offset), `0x8007E66C` `sth r0,[r3+184]` (index++). Both stack slots it uses for the
offset are zeroed in the prologue (`0x8007E508`/`0x8007E50C`), so the type-0 and type-1 arms always
append offset 0. The pair tables are what put a nonzero offset on a slot:

```
0x802043E0: [00000025 00010000] [00000026 00010000] ... [0000002C 00010000]
            [0000001B 00020000] [0000001C 0003B000] [0000001D 00056000] ...
0x80204420: [0000001B 00020000] [0000001C 0003B000] ... [00000022 000EC000]
            [00000025 00010000] ...
```

The caller's `0x8007DBB8` arm (opcode 9) does not roll anything back - it seals the sequence and
arms the streamer. It writes `0xFFFF` at the sequence position of the *current* index (the
terminator one past the last append, not a pop), calls `0x8007E2CC`, and sets the state halfwords
`[r29+0] = 3`, `[r29+2] = 1`. `0x8007E2CC` is what hands the sequence to the streamer: it reads
`[r3+0x14]` (sequence[0]), indexes `[[r2+0x990]]` with it, and stores the result to `[CH+0xF4]`
together with `[CH+0x4C]` into `[CH+0xF8]` and 0 into `[CH+0xB8]`.

**The run.** With the sequence `26, 7, 0xFFFF`, offsets 0, `[r29+0xF4] = 0x80208D20`, the cursor at
`0x78000000`, and the descriptor's hardware byte matched so the mailbox helper returns 0:

```js
const CH = 0x803E5E2C;
bus.write32(0x80247AA4 + 0x96C, CH);
bus.write32(CH + 0x14, 0x001A0007);        // halfwords 26, 7
bus.write32(CH + 0x18, 0xFFFFFFFF);        // then 0xFFFF, 0xFFFF: end of sequence
bus.write32(CH + 0x4C, 0);                 // slot offsets 0 and 0
bus.write32(CH + 0xF4, 0x80208D20);        // set 26's first entry
bus.write8(0x8025030C + 0x24, bus.read8(0x780C0003));  // 0x800065B0's ready test
cpu.pc = 0x8007E134; cpu.lr = 0xDEADBEEF;
```

Result: 19 472 instructions, 79 records emitted, the cursor ending exactly at `0x780008A4`
(79 * `0x1C`), `[r29+0xB8]` back to 0 and `[r29+0x14]` left as `0xFFFF`. Every one of the 52
records the dumps cover is byte-identical - 50 from set 26's entries 0-49, then 50 through 66 from
set 7's entries 0-16 - and the run's records at the two coverage gaps are the only part of the
79 that no dump can confirm.

**A model bug this run exposed.** `cmpi`'s immediate is sign-extended, but the engine passed the
raw 16 bits into a signed compare, so `cmpwi cr1,r3,-1` at `0x8007E1E4` compared against 65535 and
never set EQ. The streamer then walked 1181 entries straight past set 26's terminator into the
tables that follow it, emitting records no window explains, until the free-space test at
`0x8007E22C` broke the loop. `engine/ppc403.js` now sign-extends `cmpi`'s operand (`cmpli`'s stays
zero-extended); with that fix the run stops on the terminator and consumes set 7 exactly as above,
and `verify-frame.mjs`, `verify-console.mjs` and `compare-frame.mjs` all still exit 0.

Two controls, same harness: the sequence `26, 0xFFFF` emits 50 records and stops, so set 26 alone
cannot explain the dump; the sequence `7, 26, 0xFFFF` also emits 79 records, but its record 50 is
the bytes the dump has at record 21 (`000B 576A`, `0260 8000`), not the dump's record 50. The
measured `0x400598` record is only produced with 26 first and 7 second. §69.8 replaces the
hand-fed sequence with the guest code that produces it.

What this settles: for frame 611 the list is set 26 (records 0-49) followed by set 7 (records
50-78), the order is carried by the halfword sequence at `[r29+0x14]`, the consumer of that
sequence is `0x8007E1EC`, the appender is `0x8007E4E0`, and the per-slot offset is zero for both
sets. The two coverage gaps still leave 15 records inside the list unchecked.

### 69.8 Where those records live: the display script table at `0x80209828`

The records the appender is fed are not built per frame and they were never dumped - they are a
script table in the image, reached through one small-data pointer:

- `[[r2+0x994]] = 0x80209828` (`0x80247AA4+0x994`, the word at `0x80248438`) holds 22 pointers,
  resolving to ten distinct entry points: `0x80209880`, `0x80209A50`, `0x80209C10`, `0x80209DD0`,
  `0x80209ED8`, `0x80209F28`, `0x80209F30`, `0x80209F48`, `0x80209F60`, `0x80209F80`. The record
  area runs to `0x80209FE0`, where a table of {index, pointer} pairs begins - that table's base is
  its own small-data word, `[[r2+0x998]] = 0x80209FE0`, used at `0x8007C208`. The records start at
  `0x80209880`, just past the six-entry set table at `0x802097D8` whose terminator ends at
  `0x80209824`.
- A record is eight bytes: `+0` opcode, `+2` subcode, `+4` argument, `+6` zero.
- `0x8007EB4C` installs one: it clears 0x108 bytes of the channel block, stores the id at
  `[CH+0xC4]`, `table[id]` at `[CH+0xC]`, zeroes `[CH+0xB8]`, `[CH+0]`-`[CH+6]`, `[CH+8]`,
  `[CH+0x10]` and `[CH+0x12]`, and puts `0xFFFF` at `[CH+0x14]`. The entry is `0x8007EB4C`, not the
  `0x8007EB44` cited earlier: the sixteen bytes at `0x8007EB3C` are `00000000 00002001 80020000
  00000118`, and `0x8007EB44` is the third of those words - it only disassembles as `lwz r0,0(r2)`
  and is followed by the invalid word `0x00000118`. Seven `bl` sites target `0x8007EB4C` and none
  targets `0x8007EB44`.
- `0x8007DAA8` executes one record per call: `r3` is the script base, the record is
  `base + 8*[CH+8]`, and the opcode at `+0` picks an arm through the word table at `0x800AC910`
  (offsets from `0x8007DA6C`). Every arm leaves `[CH+8]` one higher, and the return value says
  whether the runner should call it again (the runner is `0x8007EA24`, whose prologue follows
  `00000000 00002001 80010000 000000C4` at `0x8007EA14`; it loops at `0x8007EB08`-`0x8007EB20`, so
  the `0x8007E9xx` in the earlier draft was a mid-function address); a 0 ends the frame's pass and
  the next pass resumes at the next record. That is why the sequence survives across frames.
- opcode 8 → `0x8007DBA0` → `0x8007E4E0`, which dispatches on the *subcode* at `+2` through
  `0x800AC8A0`; subcode 0 is `0x8007E520`, `lha r5,[record+4]` with offset 0 (§69.7's table).
- opcode 7 → `0x8007DB88` → `0x8007E690(record, 7)`, which dispatches on the subcode too; its
  subcode-0 arm `0x8007E6E0` writes the argument to `[CH+0xBA]` and `[CH+0xBC]` - a "current set"
  field, not an append.
- opcode 1 → `0x8007DB04` → `0x8007E950`, which writes a six-byte `0x5F`/`0x60` record at the list
  cursor (`0x5F` when the subcode is below `0x200`, `0x60` with `0x200` subtracted otherwise).
- opcode 9 → `0x8007DBB8`, the seal that terminates the sequence and arms the streamer (§69.7).

**Which slot says 26 then 7.** Slot 7 (`0x80209ED8`) is the only one that appends those two:

```
80209ed8  0001 0000 0200    opcode 1, subcode 0,   argument 0x0200
80209ee0  0001 0200 0E00    opcode 1, subcode 0x200
80209ee8  0007 0000 001A    opcode 7, subcode 0,   argument 26  -> [CH+0xBA]
80209ef0  0007 0000 0007    opcode 7, subcode 0,   argument 7
80209ef8  0007 0000 0019    opcode 7, subcode 0,   argument 25
80209f00  0008 0000 001A    opcode 8, subcode 0,   argument 26  -> append set 26
80209f08  0008 0000 0007    opcode 8, subcode 0,   argument 7   -> append set 7
80209f10  0009 0000 0000    opcode 9            -> seal + arm
80209f18  0004 0001 0000    opcode 4
80209f20  0005 0000 0000    opcode 5
```

The other slots' type-0 appends, read out of the same table:

| slot | script | appends (opcode 8, subcode 0) |
|---|---|---|
| 0, 3, 4, 5 | `0x80209880` | 20, 25, 37, 46, 50, 51, 52, 55 |
| 1 | `0x80209A50` | 49, 25, 37, 46, 50, 51, 53, 56 |
| 2 | `0x80209C10` | 49, 25, 37, 46, 50, 51, 54, 57 |
| 6 | `0x80209DD0` | 36 |
| **7** | **`0x80209ED8`** | **26, 7** |
| 8-15, 18, 19 | `0x80209F28` | none (the body is a single opcode `0x0A`) |
| 16, 17, 20, 21 | `0x80209F30`, `0x80209F48`, `0x80209F60`, `0x80209F80` | none |

No other slot produces 26 then 7, and no slot produces an append before them, so the dump's list
pins slot 7 as the script that frame ran. What the dump cannot show is the id at `[CH+0xC4]`; the
match is by the appends, not by reading that field.

**Nothing in this build forms the scripts' address.** The sweep decodes every word of the 4 MB
image and carries a constant per register through `lis`, `addis`, `addi`, `addic`, `ori`, `oris` and
`xori`, all with sign-extended immediates, and resolves 16-bit load/store displacements against a
known base. It reports no instruction forming an address in `0x80209828`-`0x80209FE0`, which covers
`lis 0x8020` + `addi`/`ori`, the `addis` form, and base-plus-negative-offset: the only immediates
anywhere in `0x6700`-`0x6800` - the window `0x80210000 - 0x67D8` falls in - are `addis
r21,r31,0x67F7` at `0x800CF164`, `addi r8,r3,0x673E` at `0x80117FC8` and `addis r13,r1,0x6705` at
`0x801C91B4`, none of them based on an address in range.

A descriptor or section table would need the address, or a base to offset from, in data, and there
is neither. The only word-aligned values inside the range are the 22 slot pointers at `0x80209828`
and the two small-data words `0x80209828`/`0x80209FE0` at `0x80248438`/`0x8024843C`; of the round
bases such a table would use - `0x80200000`, `0x80208000`, `0x80209000`, `0x80210000` - not one
occurs anywhere in the image. `[r2+0x994]` is read once at `0x8007EB5C` and never stored. The
`0x80209FE0` word is not a bound on the scripts but the base of a different table: `0x8007C208`
takes it as `r29` and `0x8007C25C`-`0x8007C2AC` index it eight bytes per entry. Slot 7's records also
appear nowhere else in the image, so this is not a copy of a table that lives somewhere else.

That leaves a narrower claim than the earlier wording: no reference to this range exists in the
image in any address form the scan can see, so a writer would have to hold the address in a
register the scan cannot resolve, and the only in-range values that exist in the image at all are
the table's own pointers. It is a static argument - no run-time watchpoint on `0x80209828` was ever
obtained. The "builder" of the per-frame command sequence is the interpreter itself: `0x8007DAA8`
per record, `0x8007E4E0` per append, `0x8007E2CC` at the seal.

**Both entry points have callers, and one installs 7.** Seven sites branch to the installer
`0x8007EB4C`: `0x8007C180`, `0x8007C894` (a tail `b`), `0x8007DC98`, `0x800933E8`, `0x80093B80`,
`0x8009526C`, `0x800A16EC`. Seven branch to the runner `0x8007EA24`: `0x8007C1C0`, `0x8007C898`,
`0x8007DC6C` (a one-instruction trampoline, `b 0x8007EA24`), `0x80093410`, `0x80093BF0`,
`0x800952F0`, `0x800A1708`. The two are used side by side - `0x8007C180` installs and `0x8007C1C0`
runs in one routine, and `0x800933E4` installs 7 with `0x80093410` running `0x40` bytes later - but
nothing here shows a caller pairing them in a fixed way. The ids
passed to the installer are `7` (`0x800933E4`), `6` (`0x800A16E8`), `0x11` (`0x8007DC94`), `0x14`
(`0x8007C890`), the byte `[r29+0xB5]` (`0x80093B80`, `0x8009526C`), and at `0x8007C180` whatever the
call at `0x8007C178` returns. Exactly one site installs 7, and slot 7 is the only script that
appends 26 then 7; which of the seven sites ran at frame 611 is not established, because
`[CH+0xC4]` was never dumped.

**The run, from the script bytes.** Channel block as `0x8007EB4C` leaves it for id 7 (0x108 bytes
zeroed, `[CH+0xC4] = 7`, `[CH+0xC] = 0x80209ED8`, `[CH+0x14] = 0xFFFF`), cursor at `0x78000020`
behind the 16-halfword prefix, then:

```js
for (let i = 0; i < 10; i++) { cpu.setR(3, 0x80209ED8); cpu.lr = 0xDEADBEEF; cpu.pc = 0x8007DAA8; run(); }
// sequence: 001A 0007 FFFF ; [CH+0xF4] = 0x80208D20 ; [CH+0xF8] = 0
cpu.lr = 0xDEADBEEF; cpu.pc = 0x8007E134; run();   // the streamer
```

Per-record instruction counts are 147, 147, 147, 147, 147, 93, 93, 114, 37 and 31 - 1103 for the
script pass - and the streamer then takes 19 472, 20 575 in all:

| record | opcode/argument | returns | `[CH+8]` after | sequence `[CH+0x14..]` |
|---|---|---|---|---|
| 0 | 1 / `0x0200` | 1 | 1 | `FFFF` |
| 1 | 1 / `0x0E00` | 1 | 2 | `FFFF` |
| 2 | 7 / 26 | 0 | 3 | `FFFF` |
| 3 | 7 / 7 | 0 | 4 | `FFFF` |
| 4 | 7 / 25 | 0 | 5 | `FFFF` |
| 5 | 8 / 26 | 1 | 6 | **`001A`** |
| 6 | 8 / 7 | 1 | 7 | **`001A 0007`** |
| 7 | 9 | 0 | 8 | **`001A 0007 FFFF`**, `[CH+0xF4] = 0x80208D20` |
| 8 | 4 | 0 | 9 | unchanged |
| 9 | 5 | 0 | 10 | unchanged |

Then the streamer emits 79 records with the cursor ending at `0x780008C4`, and all 52 records the
dumps cover are byte-identical - the same result §69.7 got from a hand-set sequence, now produced
by running the script. Both the set index and the armed entry pointer come out of guest code:
`[CH+0xF4] = 0x80208D20` is `0x8007E2CC` indexing `[[r2+0x990]]` with the sequence's first halfword.

**One ordering detail the run makes explicit.** The interpreter's two opcode-1 records write twelve
bytes of `0x5F`/`0x60` records at the cursor, and those bytes are not in the dump. The appends
themselves write nothing to the list - they only extend the sequence - so the list is written by
the *next* walk, after `0x80008F78`/`0x80009050` have put the cursor back at `0x78000000` and the
prefix writers have filled `0x78000000`-`0x7800001F`. In the run above the cursor reset has to be
applied by hand because the harness starts mid-frame; leaving the cursor where the script pass left
it puts record 0 at `0x7800002C` and matches nothing. The absence of `0x5F`/`0x60` records in every
dumped list is therefore a consequence of the reset, not evidence that the script never ran.

## 70. The DSP application port: the list now has a consumer

`engine/sharc.js` is the CG board's other half, ported from the image probe227 dumped from frame
560 on (`dumps/p227-prog-2000.bin`, the application the host copies over the loader). It is a port
of the routines, not an instruction interpreter: each handler is transcribed from its disassembly
range, and every constant in it is the one the dumped instruction loads.

Ported, by address:

| range | what it is |
|---|---|
| `0x20098`-`0x200A9` | the walk entry: `I4 = 0x400000`, `R0 = DM(I4, M1)`, `I0 = R0`, `I14 = DM(0x28283, I0)`, `JUMP (M8, I14)` with `0x2400048 = 1` and `0x2821F = 0` in the delay slot |
| `0x200AA`-`0x200D5` | index 0, the walk's end: `0xEEE0` to `0x407FF2`, the reply block to `0x400010`-`0x400033`, `RTI (DB)` |
| `0x20122`-`0x20127` | index 2: one word, `0x240004A = 0` |
| `0x2012A`-`0x20161` | index 3: six words, `M6 = w0`, `M7 = w1`, `I1 = w2`, `I2 = w3`, the `0xFE45` pair to `0x28220`, `0x2400046`/`0x2400047` |
| `0x2010F`-`0x20121` | index 1: eight words, the three 32-bit values and the delay-slot overwrites |
| `0x207F6`-`0x2084C` | index `0x42`: the 14-word tile record, `0x24802C0`-`0x24802C3`, the copy loops |
| `0x2007D`-`0x20095` | the loader's bit-7 link test, `M0 = 0`, `I0 = 0x3400000`, `R14 = 0x80` |

The dispatch table's entries are the six probe228 measured (`0x00` -> `0x200AA`, `0x01` ->
`0x2010F`, `0x02` -> `0x20122`, `0x03` -> `0x2012A`, `0x42` -> `0x207F6`, `0x62` -> `0x20CBF`).
Any other index throws with its address rather than being skipped, and the copy's source is the CG
ROM, which is not in this repository: the tile loop counts pixels and writes zeros.

**`engine/dsp-check.mjs` runs it over frame 611's own dump** (`dumps/p229-f0611.txt`) and matches:
12 records, 8 tile records, 24 576 pixels, and every hand-read fact of §68.3/§68.4 - the
`0x02`/`0x03`/`0x01` prefix ending at word `0x11`, `0x240004A = 0`, `0x2400044 = 0x0003467B`,
`0x240004C`/`0x2400049`/`0x2400052` = 0, the `(M6 +/- I1)` pair, and the record at `0x40011B`
decoding to source `0x36B456A`, destination `0x02608000`, stride 1, 64x64, format 0.

**Correction: the engine has no live list yet, and the `0x65` was not one.** The first half
`0x78000000` carries after boot is the program the host stages for the loader - probe227 traced
`I1` walking it from `0x400000`, and its first word `0x0065` is program data, not a record index.
Consumption is now triggered where the guest finishes a frame's list (the cursor reset and
terminator in `0x80009050`, `0x80009078`/`0x8000907C`) and gated on the frame loop having started;
the bank flip is *not* a per-frame event, which the earlier wiring assumed.

Measured on the current boot (`M0_MAX=800000000 M0_AFTER=120000000 node engine/m0.mjs --init`, 219
frames): `[0x80250000] = 1`, so `0x8000202C` takes its counter path and reaches `0x80002084`, and the
branch at `0x8000208C` now falls through to `0x80009050` - the fourth hit of that address is called
from the frame handler itself (`M0_STOP=0x80009050 M0_STOP_N=4`, `lr = 0x80002094`), so the guest
builds a list every frame. `0x80008F78` is still reached, but only from the 2D init
(`lr = 0x80050AEC`). The channel block at `0x803E5E2C` is untouched (`[CH+0xC] = 0`, `[CH+0xC4] = 0`,
`[CH+8] = 0`, `[CH+0x14..] = 0`, `[CH+0xF4] = 0`): no display script is installed, so the list the
guest builds carries the init's records, not the frame-611 list. (The five zeros were the summary line
reading the block's state word as a pointer, not the block: `§70.9` measures the same run with the
readout fixed and finds script id 7 installed in it.)

**What that branch tests.** Not a state word of its own: `0x80002084` calls `0x800090A8`, which is a
bare `b 0x800065B0`, so its return is the mailbox compare - `lbz r3,[0x780C0003]` (the code builds
the address as `0x780C7EC0 - 0x7EBD`), `lbz r4,[descriptor+0x24]` (the tag, through `[[r2+8]]`),
`xor`, then `rlwinm r3,r3,0,24,25`, i.e. `(byte ^ tag) & 0xC0`. Nonzero branches at `0x8000208C` to
`0x80008F78` (the cursor reset, nothing appended); zero falls to `0x80009050` (the terminator and the
bank flip that hand the list to the DSP). Three gates precede it: `[[r2]]` = `[0x80250000]` nonzero
(`0x80002030`/`0x80002040`, else `b 0x80006720` and out), the counter `[0x80250034]` with bit 31
clear after its increment (`mtcrf 0x1` + `bso cr7` at `0x80002070`/`0x80002074`, so an even counter
value), and `[0x80250006]` (`global+2`) zero (`0x80002078`/`0x80002080`).

Why it failed then, and what the current build does, measured with the guest code itself: a probe
runs `0x8000202C` from `ram.bin` with `[[r2]] = 1`, counter 1 so the increment gives 2, `global+2 = 0`
and the tag word at `0x80250330` set to `0x80003103` (`0x80`), varying only the byte at `0x780C0003`:

| byte at `0x780C0003` | tag | `(byte^tag)&0xC0` | branch |
|---|---|---|---|
| `0x8C` (tag-sourced bit 7, §70.4) | `0x80` | `0x00` | `0x80009050` |
| `0x0C` (written-byte bit 7, the old model) | `0x80` | `0x80` | `0x80008F78` |
| `0x80` | `0x80` | `0x00` | `0x80009050` |
| `0x4C` (a walk's end status) | `0x80` | `0xC0` | `0x80008F78` |

So the bit-7 rule was the whole difference on that run: `ustat1`'s `0x0C` against the tag's `0x80` set
bit 7 of the xor, and every frame skipped the list. With §70.4's answer (`0x80` when the tag's bit 7
is set, bits 0-6 zero) the xor is zero and the branch takes `0x80009050` for that state.

Before §70.5's change the build ran the frames but still took `0x80008F78`: the 2D init's own
`0x80009050` call (`0x80050B08`) toggles the tag byte through `0x80006500`, so the tag read `0x00`
while the model's byte was still `0x80` - measured at the second hit of `0x8000208C`
(`M0_STOP_N=2`): `r3 = 0x80`, the word at `0x80250330` = `0x00003013` (tag `0x00`) and the lane-3 word
at `0x780C0000` = `0x00800080` (byte `0x80`). The board's byte is the SHARC's to write, and `probe225`
caught it disagreeing with the tag (lane 3 `0x80`, tag `0x00`) on frames 609-614, so the model has to
post the DSP's own bit-7 toggle rather than echo the tag at write time; §70.5 records that model and
the run it produces.

The mailbox is not what stops it either: sampled at the wait, the tag at `[[r2+8]]+0x24` is
`0x80` and the DSP's byte is `0x80`, so `(byte ^ tag) & 0xC0 = 0` and `0x800065B0` reports
agreement. What `0x2001C` is was settled afterwards (probe230, §70.2): it is the list-walk vector,
`JUMP (0x00020098)`, and the byte switch that follows it at `0x2001D`-`0x20025` never executes, so
the DSP does not decode the host's byte in the application era and nothing needs porting there. The
record handlers below are reached when the game interrupts the DSP with a list.

### 70.1 The byte switch after the vector, and the table at `0x20026` (never executed)

The words at `0x2001D`-`0x20025` form a byte switch: `BIT CLEAR USTAT1 0x40`, `I4 = 0x00400000`,
`R0 = DM(0x03400000)`, `R0 = FEXT R0 BY 0:7`, `I15 = R0`, `PX = PM(0x00020026, I15)`,
`I15 = PX2`, `JUMP (M8, I15)`, with twenty-one words at `0x20026`-`0x2003A` and `IDLE` at
`0x2003B`. It is *not* the entry at `0x2001C`: that word is `JUMP (0x00020098)`, the list-walk
vector, which `probe230` traced nine times in twelve frames (§70.2).

The switch is never entered. While the host's byte sat at `0x0C` for frames 585-618, probe230's
trace has zero executions of `0x2001D` or `0x20020`-`0x20026`, so `PX = PM(0x00020026, I15)` never
runs and **the table is never consulted**. It is listed here only so the words are not mistaken for
a live byte-to-target mapping; read as `PX2` = bits 47..16, one word per byte, they are:

| byte | word | byte | word | byte | word |
|---|---|---|---|---|---|
| `0x00` | `0x000200C9` | `0x07` | `0x0002012D` | `0x0E` | `0x00020282` |
| `0x01` | `0x000200FE` | `0x08` | `0x00020176` | `0x0F` | `0x0002028C` |
| `0x02` | `0x0002010E` | `0x09` | `0x0002019B` | `0x10` | `0x000202F9` |
| `0x03` | `0x00020113` | `0x0A` | `0x000201DC` | `0x11` | `0x000202EE` |
| `0x04` | `0x00020116` | `0x0B` | `0x000201DE` | `0x12` | `0x000202C5` |
| `0x05` | `0x00020119` | `0x0C` | `0x00020007` | `0x13` | `0x000202BC` |
| `0x06` | `0x00020121` | `0x0D` | `0x00020238` | `0x14` | `0x00020298` |

Those values do not resolve to handler entries in general - `0x00` lands inside the DMA/copy routine
at `0x200C9`, `0x02` on the `RTS` at `0x2010E`, `0x06` in the delay slot at `0x20121` - which fits a
leftover block the application does not reach. Nothing is ported from this table: in the application
era the DSP's byte comes from the walk's own `USTAT1` writes (`0x200AA`, `0x200D4`), as §70.2 shows.

### 70.2 `0x2001C` is the list vector, not a mailbox dispatch

`probe230` traces `:dsp1` over frames 596-612 (`dumps/p230-dsp.tr`, 437,044 bytes) while sampling
the host's byte from data space `0x3400000` once per frame, and it settles the question: the block
at `0x2001D`-`0x20025` is **never executed**.

| PC | executions in the trace |
|---|---|
| `0x2001C` (`JUMP (0x00020098)`) | 9 |
| `0x20098` (the walk's entry) | 9 |
| `0x200A0` (dispatch by list index) | 9 |
| `0x20815` (inside the tile handler `0x207F6`) | 78 |
| `0x2001D`, `0x20020`-`0x20026` (the byte dispatch) | 0 |

The host's byte read `0x0C` at every frame 585-618, `I4` walked the list (`0x400011`,
`0x400073`, `0x4000D5`, `0x400153`, `0x400233`, `0x4002B1`, `0x400383`, `0x400463`, back to
`0x400011`), and `R0`/`I15` were the tile handler's - the application was consuming lists the whole
window.

So `0x2001C` is the interrupt vector for the list walk (`JUMP 0x20098`), and the switch that follows
it is code that this window never reaches; the 21-word table at `0x20026` is never consulted while
the host writes `0x0C`. The premise that `0x1C` is the mailbox entry is wrong, so the byte-to-target
pair it was meant to give does not exist there.

What that implies: in the application era the DSP does not decode the host's byte at all. It reads
`DM(0x3400000)` only in the loader (`0x20086`, the bit-7 link test), and its own status byte is
written by the walk (`0x200AA`'s `BIT SET USTAT1 0x40`, `0x200D4`'s `BIT TOGGLE USTAT1 0x80`),
independent of what the host wrote. probe214's `0x0C` at `0x03400000` is that status, not a command
the DSP dispatched. The bus's mailbox model therefore should take its app-era answers from the
USTAT1 writes the walk makes - bit 7's source is the channel's tag, not USTAT1 (§70.4) - and the
`0x20026` table stays unported because nothing reaches it.

### 70.3 The engine's app-era answers, and the assert they reach

**The assert no longer fires; the measurements in this section are the state before §70.4 corrected
the answer's low bits.** On that build the 2D init's assert halted the boot. With §70.4's answer the
same assert returns `0`, `0x80003E34` completes, and the run reaches `0x800022B4` with 219 frame
interrupts and `[0x80250034] = 0xDA` (§70.4).

The answer the walk implies, as §70.4 settles it - bit 7 from the channel's tag, bits 0-6 zero:

- `engine/sharc.js`: USTAT1 rests at zero; the end handler sets bit 6 (`0x200AA`'s `BIT SET USTAT1
  0x40`) before the toggle-and-store at `0x200D4`/`0x200D5` and clears it at `0x200D0`, so a finished
  walk leaves `ustat1` at `0xC0` (first) and `0x40` (next);
- `engine/bus.js`: once the loader's block sum has gone out (`cgPhase` 2 completes, `cgAppRunning`),
  a command's answer is the channel's tag in bit 7 with bits 0-6 zero - `0x80`/`0x00` on this boot.
  The loader era's exchanges are untouched, since that is when the guest is talking to `0x20086`'s
  loop, not to the application.

**Measured on the USTAT1-answers build this section describes (superseded; §70.4 reruns it),
`M0_MAX=400000000 M0_AFTER=120000000 node engine/m0.mjs --init`:**

| | previous answers | USTAT1 answers |
|---|---|---|
| target `0x800022B4` | reached at 215,311,086 steps | **never reached** |
| final PC | `0x8000C30C` (`lr` `0x8007E978`) | `0x8000A9AC`, spinning |
| CG mailbox at the end | ppc `0x0C`, sharc `0x80` | ppc `0x0F`, sharc `0x0C` |
| display script, DSP walk | none, 0 walks | none, 0 walks |

The CG wait still exits at step 6,400,414, as before; after that the console path runs, and from
some point before 336,592,896 steps the guest is inside `0x8000A980` - the routine the notes already
record as an assert (§18, called from `0x80050AE4` in the 2D init) - with `PC` and `lr` at
`0x8000A9AC` and the `udelay` loop at `0x8000AA10`, i.e. it fails a check and asserts.

**The halt is not the `0x800065B0` test, and this correction replaces an earlier guess.**
`0x800065B0` - a bare comparison of bits 6-7 of the DSP's byte with the tag at `[CH+0x24]`, with no
retry of its own (`rlwinm` then `blr`, returning `(byte ^ tag) & 0xC0`) - is
**never executed** in this run: `M0_STOP=0x800065b0` spends the whole 400,000,000-step budget without
firing, and the run's own watch list never sees it either. It sits after the main loop is entered,
which never happens. The assert's own words at `0x8000A980` say where the check is:

```
8000a980  7c0802a6  mflr r0
8000a984  9421ffc0  stwu r1,-0x40(r1)
8000a988  90010048  stw  r0,0x48(r1)
8000a98c  80820028  lwz  r4,0x28(r2)
8000a990  3c60ff1f  lis  r3,0xFF1F
8000a994  4bffe729  bl   0x800090BC
8000a998  2c030000  cmpwi r3,0
8000a99c  3c00004c  lis  r0,0x4C
8000a9a0  30604b40  addic r3,r0,0x4B40
8000a9a4  4182000c  beq  0x8000A9B0
8000a9a8  4800002d  bl   0x8000A9D4
8000a9ac  48000000  b    0x8000A9AC     ; the halt
```

The `bl` at `0x8000A994` lands on `0x800090BC` (`0x8000A994 - 0x18D8`), not on the `0x80004638` an
earlier reading of these words gave. That routine takes `[r2+8]` (the channel pointer), writes
`0x306F9` to `+0x10`, `0` to `+0x14` and `+0x1C` and `0x78000000` to `+0x18`, then tail-branches
(`b 0x8000590C`) into `0x80005910`, so it returns exactly what `0x80005910` returns. An earlier
reading of the branch above had it backwards: `r3 != 0` takes the `bl` at `0x8000A9A8` and falls
onto the self-branch at `0x8000A9AC`, while `r3 == 0` branches to `0x8000A9B0`, restores `r1` and
`lr` and returns. So the halt is a *nonzero* code, and `0x8000A9D4` is a delay: it shifts the
code left five (`slwi r31,r31,5`), spins the loop at `0x8000A9F4`-`0x8000AA30` (the `udelay` counted
at `0x8000AA10`) for that many timebase ticks and returns to the self-branch. `r3` is the fixed
`0x4C4B40` set at `0x8000A9A0`, so the delay is always `0x4C4B40 << 5` = `0x9896800` ticks
(160,000,000), not the failing code: measured, the self-branch at `0x8000A9AC` is reached at step
336,342,852, 160,000,030 steps after the assert's return.

**Measured:** `M0_STOP=0x8000a998` stops at step 176,342,822 with `r3 = 0x5`, and
`M0_STOP_N=2` never fires in the whole 400,000,000-step budget - the assert's call happens once and
reports code `5`, `0x80005910`'s fourth test. `0x80005910` numbers its returns by the test that
fails:

| code | test |
|---|---|
| 1 | `0x8000597C`: `[[r2+4]+0x0B] & 0xC0 == 0` - the early out at `0x80005980`, before any posting |
| 2 | `0x800062D0` |
| 3 | write `0x0D` to `0x780C0003` and wait for it (`0x8000466C`, `r3 = 0x0A` retries) |
| 5 | `0x80003E34`, the parameter-window self-test |
| 7 | `0x800038CC`, or the second `0x80002F30` dispatch (both branch to `li r3,0x7`) |
| 8 | the first `0x80002F30` dispatch on the block at `r1+0x68` |
| 0xA, 0xB | the two `0x800040E4` submits at `r28+0xF00` (`0x240`/`0x27C0`, then `0x2800`/`0x2800`) |
| 0 | all of them passed |

**Which check fails, measured.** `M0_STOP=0x80005a34`, the instruction after `bl 0x80003E34`, leaves
`0x80003E34` through its first `cmpwi` (`0x80003F24`) and its `bne` to the common exit at
`0x800040C0`, so the first sub-check fails before any of the `0x03500000` reads are reached. The
value it returns depends only on bit 7's source (§70.4): with the guest's written byte supplying
it, `r3 = 0x20000000`, whose `M0_RING=1` trace comes from `0x800046F8`; with the tag supplying it,
`r3 = 0x1000000C` from `0x800046E0`. Both leave through the same two instructions. That sub-check is a
parameter-window write: `lis r3,0x340; addic r3,r3,0x1` = `0x03400001`, `li r4,4`,
`bl 0x8000614C`, and its return is passed straight out. `0x8000614C` stores command `0x0F` and the
address and word halves into `0x780C7F80`-`0x780C7F8C`, toggles the channel's tag byte `[CH+0x24]`
(`xori 0x80` at `0x80006248`), and tail-branches to `0x8000466C` with `r3 = 5`, the retry count.

`0x8000466C` is the wait that fails. Each pass reads `0x780C0003` and spins `0xC80` timebase ticks
(`0x8000469C`-`0x800046AC`); when `r31 > r3` it returns `0x20000000` at `0x800046F8` (the timeout),
otherwise it xors the channel's tag byte `[CH+0x24]` with the mailbox byte and moves the xor's
bit 7 into `CR7`'s LT (`0x800046C8`-`0x800046CC`, `rlwinm` then `mtcrf 0x1`), looping back to
`0x80004690` while that bit differs; when it matches, the answer is accepted only if its bits 0-6
are zero (`rlwinm.` at `0x800046D8`) - returning `0` then, and `0x10000000 | answer` otherwise. The
two conditions are therefore "bit 7 equals the tag" and "bits 0-6 are zero", i.e. exactly `0x80`
while the tag's bit 7 is set.

Measured at the timeout (`M0_STOP=0x800046f8`, step 176,342,799, with the written byte as bit 7's
source): `r29 = 5`, `r31 = 6`, `r8 = 0x0C`
- the answer byte - and `M0_DUMP=0x80250350` gives the channel pointer `0x8025030C`, whose word at
`+0x24` reads `0x80003103`, so the tag byte is `0x80`. The answer `0x0C` fails both conditions: bit
7 is clear against the tag's set bit, and bits 0-6 are `0x0C` rather than zero. The five retries are
spent, the wait returns `0x20000000`, `0x80005910` returns `5`, and the assert halts. With the tag
supplying bit 7 that exit is not reached at all (§70.4).

The wait the same routine makes for its `0x0D` write passes, which is what shows these are the two
conditions being applied: `M0_STOP=0x800046d0 M0_STOP_N=1` - the first pass of this wait anywhere in
the boot, step 176,323,260 - has `r29 = 0x0A` (matching the `li r3,0xa` at `0x800059E8`), the answer
`0x00` and `CR7`'s LT clear, so bit 7 matched the tag (whose bit 7 was clear then, the other side of
the toggle) and bits 0-6 were zero, and it returned `0`.

So the check that failed is `0x80003E34`'s first sub-check, the answer to the `0x0F`
parameter-window write to `0x03400001`: the byte the wait wants there is the tag with bits 0-6 clear
(`0x80` on this boot). That is what §70.4's answer now produces, so the wait returns `0`, the
sub-check passes and the assert does not fire; the two intermediate builds (`0x0C` from USTAT1 alone,
then `0x8C` with the tag in bit 7) are the measured steps that isolated the two conditions.

### 70.4 The split answer: bit 7 from the channel's tag, bits 0-6 zero

The app-era answer is `tag & 0x80`, where the tag is the byte at `[[r2+8]+0x24]` - the byte
`0x8000466C` compares against and `0x80006500`/`0x80006248` toggle. Its bits 0-6 are zero: the
application's own byte is an idle status, not USTAT1's low bits. The loader era's answers are
unchanged, since that is the era of `0x20086`'s loop.

**Why the low bits are zero, measured and decoded.**

- **MAME's semantics.** `cgboard_dsp_comm_r_ppc` returns `m_dsp_comm_sharc` (the DSP's byte) and
  `dsp_comm_sharc_r` returns `m_dsp_comm_ppc` (the host's byte). A SHARC *read* of `0x03400000`
  therefore hands back the host's byte, so probe214's `0x0C` there is the host's last command, not
  USTAT1 - the `0x0C` an earlier revision seeded USTAT1 with had no support.
- **The dumped application's own stores.** unidasm over `p227-prog-2000.bin` lists every write to
  port 0: `0x200AB` (`DM(0x03400000) = USTAT1`, after `0x200AA`'s `BIT SET USTAT1 0x40`) and `0x200D5`
  (after the `0x200D4` `BIT TOGGLE USTAT1 0x80`, past the `RTI (DB)` delay slot). Nothing sets bits
  0-4, and bit 6 is set only for the body of the walk-end handler, which clears it again at `0x200D0`.
  Outside that window the byte is `0x00`/`0x80`.
- **Lane 3, measured.** `0x00` until frame 487, `0x82` in the frame the application became executable,
  then `0x80`/`0x00` from frame 490 (probe197/198), and `0x80` on frames 609-614 (probe225) - bits 0-6
  zero in every sample. probe230's `0x0C` is the host's byte as the SHARC reads it, not lane 3.
- **The guest's own demand.** `0x8000466C` accepts only when bits 0-6 are zero after the bit-7 match
  (§70.3), which is exactly this byte.

**Measured after the change, `M0_MAX=800000000 M0_AFTER=120000000 node engine/m0.mjs --init`:** the
boot passes the 2D init and **reaches `0x800022B4`** - 335,311,086 steps, 219 external interrupts
taken and raised, `[0x80250034] = 0xDA` (one per frame), `[0x80250000] = 1`, LAN 58,980 bytes, the
self-test's exchanges at steps 182,257,612-182,280,920, and the last CG exchange `wrote 0xC, answer
0x80` at step 197,204,912. `M0_STOP=0x800046f8` (the old timeout) never fires.

**After §70.5 a list is built and a walk runs.** With the byte posted by the ported end handler, the
frame handler's `0x8000208C` now falls through to `0x80009050` (the fourth hit's `lr` is
`0x80002094`), and the run reports `6 walk(s), 18 records`: each walk stops at the first record index
the port has no handler for, `0x5`, in the list `0003 0100 00c0 0100 00c0 fe45 fe45 0005 ...` at bank
1 (`M0_DSPDUMP=1`). Tile records, pixels and the display script are still zero - the script at
`0x803E5E2C` is untouched, so what the guest commits is not a frame's list yet.

### 70.5 The byte comes from the SHARC's own end handler

The application era's answer is no longer the channel's tag echoed at write time: it is the byte
`SharcApp.endHandler()` produces from the dumped program. The handler is `0x200AA`-`0x200D5`: `BIT SET
USTAT1 0x40` then `DM(0x03400000) = USTAT1` (`0x200AA`/`0x200AB`), `BIT CLEAR USTAT1 0x40`
(`0x200D0`), and past the `RTI (DB)` delay slot `BIT TOGGLE USTAT1 0x80` with the second store
(`0x200D4`/`0x200D5`). One call therefore leaves bit 6 clear and flips bit 7, posting `0x00`/`0x80`
with bits 0-6 zero - the value §70.3's wait accepts.

Three model decisions follow from the guest's own code, each forced by a measured failure:

- **The parity is seeded at the handover.** When the loader's phase-2 close sets `cgAppRunning`, the
  ported `ustat1` takes the tag's bit 7. Without that the first application write toggles the tag and
  the byte in opposite directions, `0x8000466C` times out and `0x800050AEC`'s init asserts.
- **The application era has no loader phases.** A write whose low seven bits are zero is an ordinary
  command once the app runs, not `0x20086`'s loop entry; without that gate the guest's first
  post-handover `0x80` re-entered phase 1, and the `0x0D`/`0x0F` writes that followed were answered by
  the loader's shadow instead of the end handler.
- **The walk runs at the host's commit** (`0x8000907C`), and its end handler is what posts the byte -
  including when the walk stops on a record index this port has no handler for, because on the
  machine that record is walked and the list still ends in the same handler. `dspFrame()` posts
  nothing: a post at the frame interrupt as well would toggle the byte twice per frame while the
  tag (`0x80006500`, once per commit) moves once, which is the mismatch §69.5 measured.

Measured after the change: the boot reaches `0x800022B4` in 335,311,086 steps with 219 interrupts,
`[0x80250034] = 0xDA`; the frame handler commits from `0x80002094`; 6 walks consume 18 records before
index `0x5`; `0x80008F78` is reached only from the 2D init. Checks: `verify-frame`,
`verify-console`, `compare-frame` and `dsp-check` all exit 0. (The stop moved to index `0x8` once §70.6
ported records 4-7: 22 records per run.)

## 70.6 The dispatch table, and the init list's records 4-7

The stop §70.5 reported (index `0x05` of the 2D init's list) is not a record the engine could guess
its way past: the handler is only reachable through the dispatch table, and the six entries probe228
caught in its 141 traced dispatches do not include it. So the table itself was dumped.

### The table, measured (probe231)

`tools/mame0289/probe231.lua` reads `:dsp1`'s data space once per frame at 600, 610 and 620 and writes
`dumps/p231-f06{00,10,20}.txt` (local only): the raw `u16`/`u32` windows at `0x28283`, then every entry
`0x000`-`0x110` decoded. The three dumps agree, and they settle the reading:

- **one 48-bit entry per index**, at `0x28283 + i` — `I0` indexes data-memory words, not bytes. Entry
  `#0x00` is `0x28283` and entry `#0x42` is `0x282C5`, which is where probe228 sampled
  `0x000200AA42A2` and `0x000207F64311`; a four-byte-stride reading does not reproduce either sample.
  (The engine's `HANDLERS` comment said "four-byte stride" — corrected in `engine/sharc.js`.)
- `read_u32` at the entry returns bits 47..16, i.e. the handler address as a plain 32-bit value.
- **all 273 entries `0x000`-`0x110` are handler addresses**: every one falls in `0x20040`-`0x2FFFF`,
  none is flagged out of range, which is what §67's `dsp-map.py` walk assumed from the other side.

The entries the guest's own lists reach, as dumped at frame 610:

| # | entry | # | entry | # | entry |
|---|---|---|---|---|---|
| `0x00` | `0x000200AA` | `0x08` | `0x0002018A` | `0x38` | `0x0002078E` |
| `0x01` | `0x0002010F` | `0x09` | `0x000201A2` | `0x39` | `0x00020798` |
| `0x02` | `0x00020122` | `0x0A` | `0x000201BE` | `0x3A` | `0x000207A2` |
| `0x03` | `0x0002012A` | `0x37` | `0x00020784` | `0x3B` | `0x000207AC` |
| `0x04` | `0x00020162` | `0x42` | `0x000207F6` | `0x3F` | `0x000207D8` |
| `0x05` | `0x0002016C` | `0x62` | `0x00020CBF` | | |

### `DM(Mn, Ix)` is pre-modify, so index 5 is two words

`0x2016C`'s `R1 = DM(M1, I4)` looked like it consumed a word after `I4`, which would have made the
record three words and put the next index in the wrong half. It does not: on the ADSP-2106x the
position of the operands is the whole difference — `DM(Ix, Mn)` outputs `Ix` and then updates it,
`DM(Mn, Ix)` outputs `Ix + Mn` and leaves the register alone (User's Manual Rev 2.1, Figure 4.3,
"Pre-Modify & Post-Modify Operations"; the 21160 Hardware Reference states it as "if the modifier comes
before the I register, the instruction is a pre-modify without update"). So at `0x2016C` both reads look
at the same two words: `I4` (the exponent, read by `0x2016D`'s `R0 = DM(I4, M2)`) and `I4 + 1` (whose
low half is the next index), with `M2 = 2` consuming both.

### The four records, ported

| index | at | words | what the handler does |
|---|---|---|---|
| `0x05` | `0x2016C`-`0x20176` | 2 | `I0` = sign-extended low half of `I4 + 1`; `R0` = exponent at `I4`; `F1/F2/F3 = SCALB ... BY R0` and `BY -R0`; the old pair at `I7 + 0x14`/`0x16` shifts to `0x15`/`0x17`; `-1.0` (`R1 = 0xBF800000` at `0x2016F`) is stored at `I7 + 0x1E` |
| `0x04` | `0x20162`-`0x2016B` | 4 + next | two 32-bit values built high-half-first (`R13 = 16`, `R1 = R1 OR LSHIFT R0 BY R13`) into `F2`/`F3`; the delay slots store the pair the previous record latched in `R2`/`R3` at `I7 + 0x18`/`0x19` |
| `0x06` | `0x20177`-`0x20181` | 3 + next | three sign-extended 16-bit values into `F0/F1/F2` scaled by `R14 = 0xFFFFFFF1` (`-15`); the raw words go to `I7 - 0x20`/`-0x1F`/`-0x1E` |
| `0x07` | `0x20182`-`0x20189` | 2 + next | two sign-extended 16-bit values into `F0`/`F1`; raw words to `I7 - 0x0D`/`-0x0C` |

`I7 = 0x28220` is the base every one of them addresses (`0x20040`'s startup writes it), which is why
`I7 + 0x1E` is `0x2823E` and `I7 - 0x20` is `0x28200`.

This port keeps no float file, so `F1`/`F2`/`F3` and the `SCALB` scaling are not modelled; the packet
length, the next index and every data-memory store are. The engine carries `R2`/`R3` between records 5
and 4 because that is the only place they are used, and says so.

### The init's chain, and where it stops now

The list at bank 1 and the handlers agree word for word. Reading the dumped 16-bit cells as the DSP
reads them:

| address | word | whom |
|---|---|---|
| `0x400000` | `0003` | index 3 |
| `0x400001`-`0x400006` | `0100 00c0 0100 00c0 fe45 fe45` | its six words |
| `0x400007` | `0005` | index 3's next index |
| `0x400008` | `0002` | record 5's exponent |
| `0x400009` | `0004` | record 5's next index (low half) |
| `0x40000A`-`0x40000D` | `ffff ffe0 ffff 8064` | record 4's two values, `-32` and `-32668` |
| `0x40000E` | `0006` | record 4's next index |
| `0x40000F`-`0x400011` | `0000 0000 7fff` | record 6's three values |
| `0x400012` | `0007` | record 6's next index |
| `0x400013`-`0x400014` | `0080 0080` | record 7's two values |
| `0x400015` | `0008` | record 7's next index |

The `0000 0000 7fff` triple is the corroboration that record 6 is read correctly: three 16-bit values
scaled by `2^-15` are `0`, `0` and `0.99997`, the identity of a rotation/scale triple, in the slot the
disassembly puts them.

Measured after the change (`M0_MAX=800000000 M0_AFTER=120000000 node engine/m0.mjs --init`): the boot
still reaches `0x800022B4` in 335,311,086 steps with 219 interrupts and `[0x80250034] = 0xDA`, and the
walk now reports **`6 walk(s), 22 records`**, stopping at `index 0x8 at 0x400015` — one record further
per walk than §70.5's 18. What record 8 (`0x2018A`) does is not ported: it reads three words
(`0x400016`-`0x400018` = `0009 0000 0009`), selects a pointer pair from four constants
(`0x24266`/`0x245C1`, `0x24235`/`0x24573`, `0x242A7`) out of bits 3-4 of the first, and takes the next
index from the third, which here is `0x9`. The rest of the list is `003f 0003 46f9 0037 ... 003a ...`
`003b`, so finishing it means records `0x08`, `0x09`, `0x3f`, `0x37`-`0x3b`. (§70.8 ports those and the
six records the tail turned out to need after them; the list no longer stops at `0x8`.)

Checks: `verify-frame`, `verify-console`, `compare-frame` and `dsp-check` all exit 0.

## 70.7 The double walk: one list counted twice, and the spin it caused

§70.6 ended with 22 records and a walk that stopped at index `0x8`. The run after it was stuck
elsewhere: `0x8007E950` (the frame-time writer of the `0x5F`/`0x60` records) was entered once and never
returned, and 3.5 M iterations of `bl 0x8000C30C` (the watchdog kick, `mftblo` + a 250000-tick gate)
plus `bl 0x800090A8` (the `(byte ^ tag) & 0xC0` compare) followed. The first report of this blamed the
mailbox parity; the measurement below corrects that.

### The tag does not move at the walk

`M0_DSPLOG` now prints the tag before *and* after each walk (`bus.logWalk`). Measured:

```
commit: byte 0x80 -> 0x0, tag 0x80 -> 0x80
commit: byte 0x0 -> 0x80, tag 0x0 -> 0x0
commit: byte 0x80 -> 0x0, tag 0x80 -> 0x80
```

So `0x8000907C` toggles the byte only; the guest's own tag toggle (`0x80006500`) lands later in the same
commit, and at every commit **entry** the two already agree. The earlier reading - "byte and tag end
opposite at every commit" - sampled the tag between the walk and that later toggle, which is a point
inside the commit where they are meant to differ.

### What was actually drifting

`consumeDspList` walked the *other* bank on every write of the bank bit at `0x78000000`. That walk goes
through `SharcApp.finish()`, which posts through `endHandler()` - so each of those walks toggled the
SHARC's `ustat1` (bit 7) while the host never received the byte, because that path did not copy it into
`cgSharcByte`. Two consequences, both measured: the walk count drifted (6 walks for 4 commits) and, once
the next commit's walk refreshed `cgSharcByte` from a `ustat1` that had been toggled an extra time, the
posted byte was one toggle away from the tag - exactly the `0x8007E968`/`0x8007E974` wait, which then
never exits.

The fix follows §70.5's own finding: the walk is one event, at the guest's commit tail (`0x8000907C`).
The bank flip at `0x78000000` is the handover and now only moves `cgSharedBank`; `consumeDspList` is
deleted. `cgParityMiss` counts commits that *start* with the byte and the tag out of step, so the
invariant is checked instead of assumed.

### Measured after the fix

`M0_MAX=800000000 M0_AFTER=120000000 node engine/m0.mjs --init`:

| | before | after |
|---|---|---|
| commits (`0x80009050`, `0x8000907C`) | 4 | **113** |
| DSP walks | 6 | **113** (1:1 with commits) |
| records / tile records / pixels | 22 / 0 / 0 | **518 / 79 / 98,368** |
| commits starting out of step | - | **0** |
| `0x8007E2CC` (display-script arm) | 0 | **1** |
| display script base / armed set | `0x0` / `0x0` | `0x0` / `0x0` |

So the guest leaves the `0x8007E974` spin (`0x8007E950` is entered twice and returns), commits a list
every frame instead of four times in the whole run, and the DSP now consumes a *frame's* lists: 79 tile
records and 98,368 pixels reach the VRAM model (zeros - the CG ROM is not in this repository). The arm
routine at `0x8007E2CC` is reached once and installs nothing: the script block is still `base 0x0`,
`armed set 0x0`, `sequence 0 0 0 0`, so the lists are the producer's own prefix and tile records, not a
display script's. (`§70.9` shows that this reading - and this conclusion - came from the summary line
dereferencing the block; the arm does store `setTable[sequence[0]]` into `CH+0xF4`.)

The boot is unchanged: `0x800022B4` in 335,311,086 steps, 219 interrupts, `[0x80250034] = 0xDA`. Walks
still abort at record `0x08` when the init's list comes round again (`first error: sharc: index 0x8 at
0x400015`), which is now a per-walk stop rather than the run's stop. Checks: `verify-frame`,
`verify-console`, `compare-frame` and `dsp-check` all exit 0.

## 70.8 The init list's tail: records 8, 9, `0x37`-`0x41`, `0x4E`, `0x4F`

The stop at `0x400015` was a porting gap, not a wall: §70.6 had only labels for what record 8 does, and
every record after it was unported, so the walk could not be followed by guessing lengths - one wrong
word count desynchronises every index after it. So the list itself was read out first.

### The list, word by word

`M0_DSPDUMP` printed the first `0x30` words of the bank at the first commit; the window is now `0x80`
(`engine/bus.js`), which covers this list whole. Measured, bank 1, at the 2D init's commit, 16 words per
row, word `i` at `0x400000 + i`:

```
0x400000: 0003 0100 00c0 0100 00c0 fe45 fe45 0005 0002 0004 ffff ffe0 ffff 8064 0006 0000
0x400010: 0000 7fff 0007 0080 0080 0008 0009 0000 0009 1809 003f 0003 46f9 0037 0000 0000
0x400020: 0038 0000 0000 003f 0003 46fb 0039 0000 0000 003a 0c00 6e11 003a 0e42 6e11 003b
0x400030: 0000 003c 0000 0000 003e 0000 000e 003e 0000 000e 003f 0003 46fb 003f 0003 46fb
0x400040: 0041 0000 0000 003f 0003 467b 0040 0000 0000 004e 0000 0000 004f 0000 0000 003e
0x400050: 0000 000e 003e 0000 511e 003a 0e42 0011 003a 0c00 0035 0000 0000 ... (zeros to 0x407FFF)
```

Reading each index and then the record's own words gives the chain the engine now walks:

```
3 5 4 6 7 8 9 3f 37 38 3f 39 3a 3a 3b 3c 3e 3e 3f 3f 41 3f 40 4e 4f 3e 3e 3a 3a 0
```

which is **30 dispatches**: 29 records and the index-0 terminator, ending with the pointer at
`0x40005C`. Before this change the same walk stopped after 22 records at `0x400015`.

### What the seven new handlers turned out to be

The dispatch entries are from probe231's table (`tools/mame0289/dumps/p231-f06xx.txt`, entry `i` at
`0x28283 + i`): `#0x08` = `0x0002018A`, `#0x09` = `0x000201A2`, `#0x37`-`#0x3B` = `0x00020784`,
`0x0002078E`, `0x00020798`, `0x000207A2`, `0x000207AC`, and `#0x3F` = `0x000207D8`. Reading the tail of
the list also required `#0x3C` (`0x000207B5`), `#0x3E` (`0x000207CE`), `#0x40` (`0x000207E2`), `#0x41`
(`0x000207EC`), `#0x4E` (`0x0002098E`) and `#0x4F` (`0x00020998`), which are the same shape as `0x3F`
and are ported with it.

| index | at | words | what it does |
|---|---|---|---|
| `0x08` | `0x2018A`-`0x201A1` | 3 | `R12 = w0`, `R11 = w1`, `R0 = w2` (the next index). `R3 = FEXT R12 BY 3:2` (bits 4..3) walks a three-step compare cascade: 0 keeps `R1 = DM(0x05, I6)` and `R2 = 2 * FEXT R12 BY 5:11 (SE)`; 1 loads `0x24266`/`0x245C1`; 2 and 3 fall through to `0x20198`'s `R1 = 0x242A7`, which overwrites `0x20196`'s `0x24235`, leaving `0x24573` as the second word. Stores: `I6 - 0x14` = `w1` sign-extended, `I6 - 0x15` = `w2`, `I7 - 9`/`I7 - 8` = the pair, and `I7 - 0x0B`/`I7 - 0x0A` = `FEXT R12 BY 0:3` in the two delay slots |
| `0x09` | `0x201A2`-`0x201BB` | 2 | `R12 = w0`, `R0 = w1` (next index). Bit 3 breaks to the stores; when it is clear `0x201A8`/`0x201A9` overwrite `0x201A6`/`0x201A7`, so the pair that survives is `0x2466D`/`0x24727`; when it is set nothing is loaded and `R1`/`R3` are record 8's. Stores: `I7 - 7` = `R7`, `I7 - 6` = `FEXT 0:3`, `I7 + 0x0E` = `R6`, `I7 - 5` = `R1`, `I7 - 4` = `R3`, `I7 - 3` = `DM(0x04, I6)` |
| `0x37`-`0x3A` | `0x20784`-`0x207AB` | 3 | `R1 = R1 OR LSHIFT R0 BY 16` over the two halves, next index `w2`; `BIT TEST IRPTL 0x00020000` then the delay-slot store to `0x2400051`, `0x2400052`, `0x240004D`, `0x2400041` |
| `0x3B` | `0x207AC`-`0x207B2` | 2 | the value is one whole word (`R1 = DM(I4, M1)`, no high-half composition), the next index is `w1`; `0x2400042` |
| `0x3C`, `0x3E`, `0x3F`, `0x40`, `0x41` | `0x207B5`, `0x207CE`, `0x207D8`, `0x207E2`, `0x207EC` | 3 | the `0x37` shape: `0x240004B`, `0x2400043`, `0x2400044`, `0x240004C`, `0x2400050` |
| `0x4E`, `0x4F` | `0x2098E`, `0x20998` | 3 | the same value into the VRAM packet buffers: `0x24802C2` and `0x24804C2` |

Two details are worth recording because they are easy to read the wrong way round:

- `0x20198` has no branch after it, so selectors 2 and 3 of record 8 leave the *same* pair
  (`0x242A7`/`0x24573`); the third pair `0x20196`'s `0x24235` would have formed never survives. The
  cascade's `ELSE R3 = R3 - 1` also runs once per comparison, so `R3` is 1 at the end only for
  selector 3 and 0 for the other three - which is what record 9 reads back when its bit 3 is set.
- `0x3B` is the only record in this run of table entries that does not compose its value from two
  halves: `0x207AC` reads `R1 = DM(I4, M1)` and `R0 = DM(I4, M1)`, so it is two words, not three. The
  init's `3b 0000 003c` is exactly that.

### Measured on the list

Walking the dumped words through `SharcApp.walk` (same code the boot runs) consumes 30 records, ends at
`0x40005C` with no unported index, and leaves:

| register | value | from |
|---|---|---|
| `0x2400041` | `0x0C000035` | the last `0x3A` (the earlier `0x0C006E11`/`0x0E426E11` are overwritten, and `0x0E420011` from `0x400055`) |
| `0x2400042` | `0` | `0x3B` |
| `0x2400043` | `0x0000511E` | the last `0x3E` |
| `0x2400044` | `0x0003467B` | the fifth `0x3F`; the four before it wrote `0x000346F9`, then `0x000346FB` three times |
| `0x2400046` / `0x2400047` | `0x02000000` / `0x01800000` | record 3, as §68.3 inferred them |
| `0x240004B`, `0x240004C`, `0x240004D`, `0x2400050`, `0x2400051`, `0x2400052` | `0` | the records whose list words are zero |

No VRAM word is non-zero: `0x4E`/`0x4F` carry `0000 0000`, so the two packet-buffer writes are zeroes,
not tile data. In data memory the two ported records land where the disassembly puts them:
`0x28217 = 0x24266`, `0x28218 = 0x245C1` (record 8's pair at `I7 - 9`/`-8`), `0x28215`/`0x28216` = 1
(its bits 2..0), `0x2824E = 9`, `0x2824F = 0` (`I6 - 0x15`/`-0x14`), and record 9's `I7 - 5` = `0x24266`
with `I7 - 4` = 0: bit 3 of its `0x1809` is set, so it stores the pair record 8 left under the
cascade's final `R3`.

This port keeps no float file, so `F0`/`F11`/`F12`/`F16` scaling in records 8 and 9 is not modelled;
the packet length, the next index and every data-memory store are. `R6` and `R7` (record 9's
`0x201AF`/`0x201B3`) are only ever loaded by those float paths, so the two slots they are stored to
carry 0 - not known, not measured - and nothing else in the port reads them.

### What the boot does with it

`M0_MAX=800000000 M0_AFTER=120000000 node engine/m0.mjs --init`:

| | §70.7 | now |
|---|---|---|
| walks / commits | 113 / 113 | **113 / 113** |
| records, all walks | 518 | **543** |
| the init's own walk | 22, stopped at `0x8` | **30, ends** |
| first abort | `index 0x8 at 0x400015` | `index 0x5f at 0x400010` (a frame list) |
| boot | `0x800022B4`, 335,311,086 steps, 219 interrupts, `0xDA` | unchanged |
| display script | base 0, armed set 0 (the readout's zeros, `§70.9`) | unchanged |

The 25 extra records over §70.7's 518 are the init walk's 8 plus the per-frame walks reaching their own
unported index later, and the boot itself is byte-for-byte where §70.7 left it: the 2D init's list completing does not by itself give the frame
producer a display script. The frame lists now abort on `0x5f`/`0x61`/`0x62` (`0x20784`'s neighbours
are not the prefix: `2@400000 3@400001 1@400008` then `5f@400010`), which is a different list and a
different set of handlers - `0x62` is already in the table as `0x20CBF` and is still not ported.

`M0_DSPLOG` grew the two things this took: each walk now prints how many records it consumed, and an
aborted walk prints the records it did get through as `index@address`, which is what showed that the
old 3-record aborts were the same desynchronised pointer and that the 15-record walk was the init's own
list. Checks: `verify-frame`, `verify-console`, `compare-frame` and `dsp-check` all exit 0, and
`dsp-check`'s frame-list walk is unchanged at 12 records / 8 tiles / 24,576 pixels (its dump carries
no record 8).

## 70.9 The display script is installed - the "installs nothing" reading was the readout's fault

§70.5, §70.7 and the README all concluded from `m0.mjs`'s summary line that `0x8007E2CC` "runs once and
installs nothing": `base 0x0`, `armed set 0x0`, `sequence 0 0 0 0`. The instruction itself is right, the
conclusion is not. The block was never empty.

### The readout was dereferencing the block

The summary line did `ch = bus.read32(0x803e5e2c)` and then read `base`/`id`/`record`/`armed` at
`ch + 0xC`/`+0xC4`/`+8`/`+0xF4`. But `0x803E5E2C` **is** the channel block - it is the value the guest
loads with `lwz r3,[r2+2412]` (`0x8007E2FC`, `r2 = 0x80247AA4`, so `[0x80248410] = 0x803E5E2C`) - and
its first two halfwords are the state/substate pair, which are both 0 whenever the block is idle. So
`ch` was 0, every field was read out of low RAM at `0x0C`-`0xF4`, and the line printed zeros for a block
that had a script. `engine/m0.mjs` now reads the block through that small-data word and prints
`block`, `id`, `base`, `record`, `armed set`, `slot offset` and `sequence[0..3]` from it.

Measured with the fixed line, same command (`M0_MAX=800000000 M0_AFTER=120000000 node engine/m0.mjs
--init`):

```
[m0] display script: block 0x803e5e2c, id 7, base 0x80209ed8, record 10, armed set 0x80207e74,
     slot offset 0x0, sequence[0..3] ffff 7 ffff 0
```

### What `0x8007E2CC` writes

Its only `bl` site is `0x8007DBD0` (`callers.py 8007e2cc 8007e2cc`: one), inside the opcode-9 arm of the
script interpreter `0x8007DAA8`:

```
8007dbb8  lha  r3, 184(r29)      ; k = [CH+0xB8], the sequence cursor
8007dbbc  li   r4, -1
8007dbc0  addc r3, r3, r3        ; 2k bytes
8007dbc4  addc r3, r29, r3
8007dbc8  sth  r4, 20(r3)        ; sequence[k] = 0xFFFF: the seal, one past the last append
8007dbcc  li   r3, 0
8007dbd0  bl   0x8007E2CC
8007dbd4  li   r4, 1
8007dbd8  li   r3, 3
8007dbdc  sth  r4, 2(r29)        ; [CH+2] = 1
8007dbe0  sth  r3, 0(r29)        ; [CH+0] = 3, armed
8007dbe4  lha  r4, 8(r29)
8007dbe8  b    0x8007DC3C        ; [CH+8] = r4 + 1, return r30
```

and the routine itself:

```
8007e2cc  mflr r0; stwu r1,-64(r1); stw r0,72(r1)
8007e2d8  bl   0x8000C30C        ; watchdog kick
8007e2dc  bl   0x800090A8        ; (byte ^ tag) & 0xC0, the same compare the frame path uses
8007e2e0  cmpwi r3, 0
8007e2e4  beq  0x8007E2F8        ; zero -> proceed; otherwise 0x8007E2E8/0x8007E2F4 re-poll
8007e2fc  lwz  r3, 2412(r2)      ; CH
8007e300  li   r0, 0
8007e304  lha  r4, 20(r3)        ; sequence[0]
8007e308  lwz  r5, 2448(r2)      ; the set table, [0x80248434] = 0x80204838
8007e30c  slwi r4, r4, 2
8007e310  lwzx r4, r5, r4        ; setTable[sequence[0]]
8007e314  lwz  r5, 76(r3)        ; [CH+0x4C], the slot offset
8007e318  sth  r0, 184(r3)       ; [CH+0xB8] = 0
8007e31c  stw  r5, 248(r3)       ; [CH+0xF8] = slot offset
8007e320  stw  r4, 244(r3)       ; [CH+0xF4] = setTable[sequence[0]]
```

Three stores: `CH+0xB8 = 0`, `CH+0xF8 = [CH+0x4C]`, `CH+0xF4 = setTable[sequence[0]]`. Nothing else,
and in particular no write to `CH+0xC`, `CH+0xC4`, `CH+0` or `CH+8` - those belong to the installer and
the opcode-9 arm.

### What the run actually did

Four stops, each on the run's first hit, with `M0_DUMP` over the block and the small-data slots:

| stop | who reached it | measured |
|---|---|---|
| `0x8007EB4C` (installer) | `lr = 0x800933EC`, `r3 = 7` | the install is `0x800933E4 li r3,7` / `0x800933E8 bl 0x8007EB4C`, in the routine at `0x800933D0` that also calls `0x80094604` and `0x8004DE08` first |
| `0x8007EA24` (runner) | `lr = 0x80093414` | `[CH+0xC] = 0x80209ED8` (script table `[0x80209828]`\[7]), `[CH+8] = 0`, `[CH+0x14] = 0xFFFF` - cleared and installed |
| `0x8007DAA8` (interpreter) | `lr = 0x8007EB08` | `r3 = 0x80209ED8`, `[CH+8] = 0`, same block |
| `0x8007DBB8` (opcode-9 arm) | `lr = 0x8007EB18`, `ctr = 0x8007DBB8` | `[CH+8] = 7`, sequence `001A 0007` (26, 7), `[CH+0xC] = 0x80209ED8`; the arm's seal later shows up as `FFFF` at `CH+0x18`, i.e. index 2, which is the cursor the two appends left |
| `0x8007E320` (the armed-set store) | `lr = 0x8007E2FC` | `r3 = 0x803E5E2C`, `r4 = 0x80208D20`, `r5 = 0`, sequence `001A 0007`, then `FFFF` at `CH+0x18` from the seal |

So the boot installs script **7** (`base = 0x80209ED8`), runs its ten records, and the opcode-9 arm at
record 7 hands set **26** to the streamer as `0x80208D20` with offset 0 - exactly the values §69.8's
hand-fed harness produced. `0x8007E2E8` was never reached in a full 335,311,086-step run, so the
routine's mailbox wait passed on its first compare; it does not spin. The `0x8007E2CC`/`0x8007E2D8`
hits are 1 each for that reason.

The end state is the streamer's, not the arm's: `[CH+0xF4] = 0x80207E74` and `sequence[0] = 0xFFFF`.
`0x8007E21C` is the only other store to `CH+0xF4` and it writes the *next* set's entry while chaining
(26 then 7, so `0x80208D20` then `setTable[7] = 0x80207E74`), and `0x8007E244` writes `0xFFFF` to
`CH+0x14` at the end of the sequence and zeroes `CH+0xB8` (§69.6/§69.7). `[CH+8] = 10` is one past the
script's ten records. Every field of the block is accounted for; nothing is missing from it, and
`0x803E5E2C` was never "untouched".

### What has to be true for a script to be installed

1. `[0x80248410]` (`[r2+0x96C]`) must hold the channel block's address, `0x803E5E2C`; the installer and
the runner both take the block from there.
2. Some caller must enter `0x8007EB4C` with `r3` = an index into the 22-entry script table at
   `[0x80248438]` (`[r2+0x994]` = `0x80209828`). At boot that is `0x800933E4`'s `li r3,7`. The installer
   zeroes `0x108` bytes of the block, stores the id at `CH+0xC4` and `table[id]` at `CH+0xC`, zeroes
   `CH+0`-`CH+0x12` and puts `0xFFFF` at `CH+0x14`.
3. The runner `0x8007EA24` must be entered (state `[CH+0]` selects its arm: 0 -> `0x8007EAF4`,
   1 -> `0x8007EA94`, 2 -> `0x8007EA70`, 3 -> `0x8007EAE4`) and the interpreter must return 1 after each
   record for the loop at `0x8007EB04`/`0x8007EB14` to keep going.
4. The script must contain opcode-8 records to build `[CH+0x14..]` (the set sequence) and an opcode-9
   record to seal and arm it. Without the opcode-8 records the seal writes `0xFFFF` at `CH+0x14`, and
   `0x8007E2CC` then arms `setTable[0xFFFF]`, which is past the table - a `lwzx` out of range rather than
   the error, and the streamer would walk whatever that word points at.
5. For the arm to produce a usable entry the mailbox compare must read 0 (the routine re-polls
   otherwise), and `sequence[0]` must be a set index whose `setTable` entry is nonzero.

The sequence is single-shot: once the streamer reaches `0xFFFF` it poisons `CH+0x14`, so a second arm
with no fresh opcode-8 appends would arm `setTable[0xFFFF]`. That is why the boot's single arm leaves
`sequence[0] = 0xFFFF` at the end of the run.

What this corrects: §70.5's, §70.7's and the README's "runs once and installs nothing". The script is
installed and consumed; what the frame lists still lack is a *different* question (the DSP lists still
stop on their own unported indices, §70.8), and the script's own output - the `0x5F`/`0x60` records the
opcode-1 records write at the cursor - was measured only in §69.7's harness, not in this boot.

Checks: `verify-frame`, `verify-console`, `compare-frame` and `dsp-check` all exit 0 after the readout
fix; the boot is unchanged at 335,311,086 steps, 219 interrupts, `0xDA`, and the DSP walk reports the
same 113 walks / 543 records / 79 tiles / 98,368 pixels.

## 70.10 The blit records, and the frame lists walk to their terminator

§70.8 left every frame list aborting four records in, on indices `0x5F`, `0x61` or `0x62` at `0x400010`.
Those are three more dispatch entries from probe231's table, plus `0x60`, which shares `0x5F`'s handler
shape and appears in the same lists:

| index | entry | range |
|---|---|---|
| `0x5F` | `0x00020CE1` | `0x20CE1`-`0x20CEF` |
| `0x60` | `0x00020CF0` | `0x20CF0`-`0x20CFE` |
| `0x61` | `0x00020C98` | `0x20C98`-`0x20CBE` |
| `0x62` | `0x00020CBF` | `0x20CBF`-`0x20CE0` |

### `0x5F`/`0x60`: two words, and a range test

Both read `w0`, `w1` and the next index, then `R3 = w0 + w1` (the record's end) is compared at `0x20CE4`
/`0x20CF3` with the start the previous record of the same kind left at `I7 - 0x15` (`0x5F`) or
`I7 - 0x14` (`0x60`). On the normal path `0x20CEA`/`0x20CF9` read a word from the blit window
(`0x01400000 + w0`, `0x01400200 + w0`) into `I7 - 0x17`/`-0x16` and `0x20CED`/`0x20CFC` store `w0` back
as the new start. Below the stored start the branch at `0x20CE5`/`0x20CF4` jumps to a dispatch on
`I0` - which is still *this* record's index (`I0 = R0` at `0x200A0`) - so the machine would run the same
record forever. That is a real quirk, and the port throws on it rather than hanging.

### `0x61`: the channel-6 blit, `w1 + 3` words

`w0` (range start), `w1` (length in words), two more words, then `MODIFY(I4, M6)` at `0x20CB7` with
`M6 = w1 - 2` steps over the payload **without reading it**, so the next index is `w1 + 3` words after
the index word. That formula is confirmed by the guest's own list, not by reading registers: the
commit that aborts on `0x61` at `0x400010` has `0000 0208 0017 00ff` at `0x400011`-`0x400014`, so
`w1 = 0x208` and the next index should be at `0x40021B` - and the memory dump has `0x0000` exactly
there, the list's terminator.

(The `GT` path at `0x20C9D` skips the length read and leaves `R12 = 0x01400000 + w0`, which `0x20CA4`
then halves into a count: an address used as a length. The port refuses that branch too.)

### `0x62`: the same channel with a pair payload, `w1 + 3` words

`w0`, `w1`, four more words, then `LCNTR = R13, DO (0x20CD7)` takes two words per pass. `R13` is
`w1/2 - 1` at `0x20CCC` **and one less again at `0x20CCF`**, so the payload is `w1 - 4` words and the
next index is `w1 + 3` words on - the same offset `0x61` has, with two more words at the head and two
fewer in the body. The first port used `w1/2 - 1` passes and landed two words late (on `0x218` at
`0x40004D`, the length word of the next record), which is how the second decrement was found.

Neither transfer is modelled: the engine has no channel 6, so the blit windows `0x01400000`/`0x01400200`
are unread (the `0x5F`/`0x60` window reads are 0) and untouched (the copy loops are not run). The port
counts the records and their payload words instead of moving them, and it makes some of the handlers'
own stores but not all of them. Exactly which, so the code and this section agree:

| handler | store | made? |
|---|---|---|
| `0x61` | `DM(I7 - 0x15) = R0` (`0x20CA2`, the fill's `w0 + 1`) | **made** |
| `0x61` | `DM(0x1C) = 0` (`0x20CB0`), `DM(0x45) = I4` (`0x20CB1`), `DM(0x47) = R12` (`0x20CB3`, `w1 - 2`), `DM(0x42) = R13` (`0x20CB4`, `w1/2 - 1`), `DM(0x1C) = 0x341` (`0x20CB6`) | **made** |
| `0x61` | `DM(0x40) = I1` (`0x20CB2`) | **dropped**: `I1` is set at `0x20CA8` from `R1 = DM(M4, I1)` (`0x20CA3`), a pointer fetched out of data memory through `I1` and `M4`, and this port models neither register. Writing 0 there would be a made-up value, so nothing is written. Nothing in the walk reads `0x40`, so the record is unaffected. |
| `0x61` | `DM(I1, M1) = R3` (`0x20CAA`, `0x20CAB`) | **dropped** - a blit-window store. |
| `0x62` | `DM(I7 - 0x14) = R0` (`0x20CC9`, `w0 + 1`) and `DM(I7 - 0x16) = MAX(R14, R1)` (`0x20CE0`, the composed last pair against the slot's own previous value; the ALU's `MAX` is taken as signed) | **made** |
| `0x62` | `DM(I1, 0x01) = R14` (`0x20CC8`, the fill), `DM(I1, M1) = R3` (`0x20CD2`), `DM(I1, M1) = R7` (`0x20CD3`), `DM(I1, M1) = R3` / `DM(I1, M2) = R1` (`0x20CD7`, `0x20CD8`) and `DM(I1 - 1) = 0` (`0x20CDD`) | **dropped** - blit-window stores. |

`0x5F`/`0x60` make both of theirs (`I7 - 0x17`/`-0x16` and `I7 - 0x15`/`-0x14`); the first of each pair
is the window read, so it lands as 0.

### What the frame lists consume now

`M0_MAX=800000000 M0_AFTER=120000000 node engine/m0.mjs --init`, `M0_DSPLOG=1` gives the per-walk counts:

| records in the walk | walks |
|---|---|
| 1 (a bare terminator) | 3 |
| **4** (prefix `2`, `3`, `1` + a `0x61`/`0x62` blit) | **102** |
| 5 | 4 |
| 6 | 1 |
| 30 (the 2D init's list) | 1 |
| 50 | 1 |
| 83 | 1 |

113 walks, **600 records**, no aborts at all - every walk ends in the index-0 handler. A full frame walk
is **4 records**, which is what 102 of the 112 frame walks are; the chain the aborts used to print for
them was `2` at `0x400000`, `3` at `0x400001`, `1` at `0x400008` and the blit at `0x400010`, i.e. the
three prefix records plus a `0x61` or `0x62`. The odd ones out are one 6-record walk, four 5-record walks, three
empty lists and two big ones: 50 and 83. **83 = 4 + 79**, the prefix plus the 79 records §69.8 measured
the display script's streamer emitting, which is the frame whose list also carries the 79 tile records
(the tile and pixel totals are unchanged at 79 / 98,368). Totals across the run: 79 tile records, 50
blit records, 16,536 payload words.

Checks: `verify-frame`, `verify-console`, `compare-frame` and `dsp-check` all exit 0; the boot is
unchanged at 335,311,086 steps, 219 interrupts, `0xDA`, and the display script block is still id 7 with
the streamer's end state (§70.9).
