/**
 * The one behavioural fact about the channel between the host's display list and the DSP: which
 * bank of CG shared RAM the DSP reads.
 *
 * `cgboard.js` implements it (`dspWordIndex` uses `bank ^ 1`), and this module states it in the
 * terms the frame path uses, because it is easy to get backwards and it decides what a handover
 * means: `0x80009050` flips the bank *after* the host has filled the visible one, so the DSP walks
 * the bank filled before the flip and the list it renders is one frame behind the one being built.
 *
 * Everything else that used to live here was description, not behaviour - the SHARC window map, the
 * Voodoo BAR regions, `offset ^ 0x80000`, and the attribution of the 32-byte head to the three
 * routines that write it. Those are in `boot-handshake.md` §19.2, §19.4 and §41.6, and §43 records
 * the tables as they stood. Keeping them here as constants with no consumer bought nothing; keeping
 * the mapping below buys the one thing the code would otherwise get wrong.
 */

/**
 * The list as the DSP sees it: the bank the PowerPC is not looking at (`bank ^ 1`, `cgboard.js`),
 * read halfword by halfword through `readSharedFromDsp` - whose offset is a halfword index.
 */
export function listForDsp(board, bytes = 0x20) {
  const halves = [];
  for (let half = 0; half < bytes / 2; half += 1) halves.push(board.readSharedFromDsp(half));
  return halves;
}

/**
 * What is still the firmware's, named rather than implied. The list crosses this boundary and stops
 * being something the port produces: the DSP program turns the halfwords into Voodoo register and
 * FIFO writes, and nothing in the port reproduces that.
 */
export const CHANNEL_UNPORTED = Object.freeze([
  'the DSP program itself: it reads the list through I4 and forms BDMA/PCI addresses through I0/I1 (probe61), and it is what turns the halfword stream into Voodoo register and FIFO writes',
  'the DSP\'s acknowledgement, i.e. the byte read at 0x780C0003 that 0x800090A8 compares with the descriptor - the port takes it as an input (probe97: 0x80 and 0x00 alternating with the descriptor)',
  'k033906::memory_w\'s actual routing to the Voodoo, including whether the `offset ^ 0x80000` translation applies to a given access: probe61 saw 0x2480000 (0x80000 into the aperture) but not what was written there',
  'the Voodoo itself: the register table, the 64-entry PCI FIFO, triangle rasterisation, the 2 MB framebuffer and 4 MB TMU, and the swap on vblank',
]);
