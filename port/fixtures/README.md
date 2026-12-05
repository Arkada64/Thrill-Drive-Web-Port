# Fixtures

Measured data the port's checks compare against, frozen here so a later measurement cannot move a
reference under them.

## `thrilldgkk-m48t58.bin`

The Timekeeper NVRAM image of the cabinet the boot checks were measured on.

| | |
|---|---|
| size | 8192 bytes (the whole M48T58Y window, `0x7D020000-0x7D021FFF`) |
| sha256 | `14a8fbdbe4b2fd2ea6b85a51e07fe8d3f0031c67fd1f823c4706d97acbf5e2fe` |
| sha1 | `4fe44b59f1fbeb5af3362ca59de86c65b60af67e` |

**Provenance.** Copied on 2026-12-04 from `tools/mame0289/nvram/thrilldgkk/m48t58`, the file MAME
0.289 writes when it exits a `thrilldgkk` run:

    ./mame.exe thrilldgkk -video none -sound none -nowindow -seconds_to_run 12 \
                 -autoboot_script probe79.lua

The contents are the game's own: 1334 bytes differ from the factory image the ROM set ships
(`gk713ka_m48t58y.35d`, sha1 `0617e2e2a0078854e2344412f8c4fbee22452ba1`), which sets only bytes
`0x00-0x0F` (the ID string `GK713` plus the 8-byte board serial) and has zeros everywhere else.
`probe 79` read the record out of this image unchanged at frame 150 and at frame 600, and MAME
rewrote the file with identical bytes at the end of that run.

**What it holds.**

    0x00  474b37313300000019984b2a4100a8c1  "GK713" + board serial
    0x10  fc1892cbffff                      the three checksum words (blocks at 0x20, 0x58, 0x5F8)
    0x20  0300000001010F0002010100000000801400010100000F0F020286a000000000010000010104000006a4044c044c044c044c000000000000
          the 0x38-byte settings record

Record `0x10-0x19` is `14 00 01 01 00 00 0F 0F 02 02`; `0x800474B8` clamps those into
`global+0x60..+0x6A`, which is the `00 00 02 02 0F 0F 00 00 00 00 14` probe 78 prints from frame
490 on. Record `0x20-0x26` is `01 00 00 01 01 04 00`, the seven settings fields `0x80052E78` tests
and `0x80052554` fills when one of them is still `0xFF`.

**Why a copy.** MAME rewrites `nvram/thrilldgkk/m48t58` on every run, so a check that read it
directly would compare against whatever the last run left behind. `tools/verify-console.mjs` reads
this file, refuses to run if its sha256 is not the value above, and never opens the live MAME file -
a later run cannot change what the check compares against.
