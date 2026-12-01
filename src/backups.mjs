import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { backup as sqliteBackup } from 'node:sqlite';
import { HttpError } from './http.mjs';

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

export function createBackupManager(db, backupDirectory) {
  mkdirSync(backupDirectory, { recursive: true });

  function list() {
    return readdirSync(backupDirectory)
      .filter((name) => /^sapphire-os-\d{4}-\d{2}(?:-[\w-]+)?\.sqlite$/.test(name))
      .map((name) => {
        const stats = statSync(path.join(backupDirectory, name));
        return { name, size: stats.size, createdAt: stats.mtime.toISOString(), month: name.slice(12, 19) };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async function create({ month = currentMonth(), force = false, suffix = '' } = {}) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, 'VALIDATION_ERROR', 'month must use YYYY-MM.');
    const safeSuffix = suffix ? `-${String(suffix).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24)}` : '';
    const name = `sapphire-os-${month}${safeSuffix}.sqlite`;
    const target = path.join(backupDirectory, name);
    if (existsSync(target) && !force) return list().find((item) => item.name === name);
    await sqliteBackup(db, target, { rate: 100 });
    return list().find((item) => item.name === name);
  }

  async function ensureCurrentMonth() {
    return create({ month: currentMonth() });
  }

  function resolve(name) {
    if (!/^sapphire-os-\d{4}-\d{2}(?:-[\w-]+)?\.sqlite$/.test(name)) {
      throw new HttpError(400, 'INVALID_BACKUP', 'Invalid backup name.');
    }
    const target = path.join(backupDirectory, name);
    if (!existsSync(target)) throw new HttpError(404, 'NOT_FOUND', 'Backup not found.');
    return target;
  }

  function download(res, name) {
    const target = resolve(name);
    const stats = statSync(target);
    res.writeHead(200, {
      'content-type': 'application/vnd.sqlite3',
      'content-length': stats.size,
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    });
    createReadStream(target).pipe(res);
  }

  return { list, create, ensureCurrentMonth, download };
}

