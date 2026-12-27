/**
 * Reserve a dump target before writing it (SEC-17). `pg_dump --file` and `fs.writeFile` follow a symlink or
 * hardlink planted at a predictable `.part`/recovery name, which would overwrite an unrelated file. Creating the
 * file exclusively first fails when anything already sits at the path, and the identity check catches a swap
 * between the reservation and the write.
 */

import { promises as fs } from 'node:fs';

/**
 * Create `target` exclusively and remember which file it is.
 * @param {string} target
 * @returns {Promise<{dev: number, ino: number}>}
 */
export async function reserveFile(target) {
  const handle = await fs.open(target, 'wx');
  try {
    const info = await handle.stat();
    return { dev: info.dev, ino: info.ino };
  } finally {
    await handle.close();
  }
}

/**
 * Assert the file at `target` is still the one `reserveFile` created. A link planted in between changes its
 * identity (or turns it into a non-regular file), so the caller can abort before the content is trusted.
 * @param {string} target
 * @param {{dev: number, ino: number}} reserved
 * @returns {Promise<void>}
 */
export async function assertReservedFile(target, reserved) {
  const info = await fs.lstat(target);
  const same = info.isFile() && (info.ino === 0 || (info.ino === reserved.ino && info.dev === reserved.dev));
  if (!same) throw new Error('the dump target was replaced while it was being written');
}
