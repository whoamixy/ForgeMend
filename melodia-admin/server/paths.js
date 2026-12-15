// Resolves the shared data directory used by both the Node admin store and the Python bot.
//
// The Python bot (config_store.py) keeps its overrides at $RAILWAY_VOLUME_MOUNT_PATH/forgemend_config.json
// (or ./data/forgemend_config.json). We place the admin store next to it so the Python bot can read the
// same file. Override with MELODIA_ADMIN_DATA (a directory) when wiring a different layout.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url))); // .../melodia-admin

export function dataRoot() {
  const explicit = process.env.MELODIA_ADMIN_DATA;
  if (explicit) return explicit;
  const vol = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  if (vol) return vol;                       // same volume the Python bot uses
  return path.resolve(pkgRoot, '..', 'data'); // repo/data (matches the bot's cwd/data when run from repo root)
}

export function storeFile() {
  return path.join(dataRoot(), 'melodia_admin.json');
}

export function adminPanelUrl() {
  return process.env.ADMIN_PANEL_URL || '';  // where the bot fetches public config from
}
