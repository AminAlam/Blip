// Writes a file whole or not at all: to a new file next to it, then swapped in. A crash, a full disk
// or someone reading at the wrong moment never meets half of it. `mode` is the file's from the start.

import { rename, rm, writeFile } from 'node:fs/promises';

let n = 0;

export async function writeWhole(file, text, { mode } = {}) {
  const tmp = `${file}.${process.pid}-${++n}.tmp`;
  try {
    await writeFile(tmp, text, mode === undefined ? {} : { mode });
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}
