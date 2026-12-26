/**
 * Persisted settings (AUD-21): the backup folder and retention live in `app_setting`, so the settings
 * screen changes them without a restart. Values are validated at the boundary; this module only stores
 * and returns them.
 */

/** The documented defaults (DEPLOYMENT_AND_BACKUP §2.3). */
export const DEFAULT_BACKUP_SETTINGS = Object.freeze({ keepLastN: 7, maxAgeDays: 30 });
const KEY = 'backup';

/**
 * Read the backup settings, falling back to the defaults for a missing row or a malformed value.
 * @param {any} prisma
 * @param {{folder: string, dataLocation: string}} defaults
 * @returns {Promise<{folder: string, keepLastN: number, maxAgeDays: number, dataLocation: string}>}
 */
export async function readBackupSettings(prisma, defaults) {
  const row = await prisma.appSetting.findUnique({ where: { key: KEY } });
  let stored = {};
  if (row !== null) {
    try {
      stored = JSON.parse(row.valueJson);
    } catch {
      stored = {};
    }
  }
  return {
    folder: typeof stored.folder === 'string' && stored.folder !== '' ? stored.folder : defaults.folder,
    keepLastN: Number.isInteger(stored.keepLastN) ? stored.keepLastN : DEFAULT_BACKUP_SETTINGS.keepLastN,
    maxAgeDays: Number.isInteger(stored.maxAgeDays) ? stored.maxAgeDays : DEFAULT_BACKUP_SETTINGS.maxAgeDays,
    dataLocation: defaults.dataLocation,
  };
}

/**
 * Store the whole settings object; the caller has already validated it.
 * @param {any} prisma
 * @param {{folder: string, keepLastN: number, maxAgeDays: number}} settings
 * @param {() => string} nowIso
 * @returns {Promise<void>}
 */
export async function writeBackupSettings(prisma, settings, nowIso) {
  const valueJson = JSON.stringify({ folder: settings.folder, keepLastN: settings.keepLastN, maxAgeDays: settings.maxAgeDays });
  await prisma.appSetting.upsert({
    where: { key: KEY },
    create: { key: KEY, valueJson, updatedAt: nowIso() },
    update: { valueJson, updatedAt: nowIso() },
  });
}
