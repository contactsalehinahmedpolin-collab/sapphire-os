#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { openDatabase, nowIso } from '../src/db.mjs';
import { config } from '../src/config.mjs';
import { hashPassword } from '../src/auth.mjs';
import { randomBytes } from 'node:crypto';
import { createBackupManager } from '../src/backups.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    email: { type: 'string' }, password: { type: 'string' },
    active: { type: 'string' }, month: { type: 'string' }, suffix: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
});
const command = positionals[0] || 'help';
const db = openDatabase(config.databasePath);

function output(value) {
  process.stdout.write(`${values.json ? JSON.stringify(value, null, 2) : value}\n`);
}

function account() {
  if (!values.email) throw new Error('--email is required.');
  const row = db.prepare('SELECT id,email,name,role,active FROM users WHERE email=? COLLATE NOCASE').get(values.email);
  if (!row) throw new Error(`No account found for ${values.email}.`);
  return row;
}

try {
  if (command === 'users') {
    const users = db.prepare(`SELECT email,name,title,role,active,last_seen_at AS lastSeenAt FROM users ORDER BY active DESC,name`).all();
    if (values.json) output(users);
    else console.table(users.map((u) => ({ ...u, active: u.active ? 'yes' : 'no' })));
  } else if (command === 'stats') {
    const counts = {};
    for (const table of ['users','clients','projects','tasks','attendance','meeting_notes','knowledge_items','kpi_entries','reports','audit_logs']) {
      counts[table] = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
    }
    output(values.json ? counts : Object.entries(counts).map(([key,value])=>`${key}: ${value}`).join('\n'));
  } else if (command === 'integrity') {
    const result = db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]);
    output(values.json ? { ok: result.length === 1 && result[0] === 'ok', result } : result.join('\n'));
    if (!(result.length === 1 && result[0] === 'ok')) process.exitCode = 2;
  } else if (command === 'reset-password') {
    const user = account();
    if (!values.password || values.password.length < 12) throw new Error('--password must contain at least 12 characters.');
    db.prepare('UPDATE users SET password_hash=?,updated_at=? WHERE id=?').run(hashPassword(values.password),nowIso(),user.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
    output(`Password rotated and existing sessions revoked for ${user.email}.`);
  } else if (command === 'set-active') {
    const user = account();
    if (!['true','false'].includes(values.active)) throw new Error('--active must be true or false.');
    const active = values.active === 'true' ? 1 : 0;
    db.prepare('UPDATE users SET active=?,updated_at=? WHERE id=?').run(active,nowIso(),user.id);
    if (!active) db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
    output(`${user.email} is now ${active ? 'active' : 'inactive'}${active ? '.' : '; existing sessions were revoked.'}`);
  } else if (command === 'backup') {
    const manager = createBackupManager(db,config.backupDirectory);
    const backup = await manager.create({ month: values.month, suffix: values.suffix || 'manual' });
    output(values.json ? backup : `Backup ready: ${backup.name} (${backup.size} bytes)`);
  } else if (command === 'secure-preview') {
    const cofounderEmail='cofounder@sapphirelead.com';
    let cofounder=db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE').get(cofounderEmail);
    if(!cofounder){
      const id=`usr_cofounder_${randomBytes(5).toString('hex')}`; const timestamp=nowIso();
      db.prepare(`INSERT INTO users (id,email,password_hash,name,title,role,department_id,availability,status_message,last_seen_at,created_at,updated_at)
        VALUES (?,?,?,?,?,'Founder','dep_exec','Offline','',?,?,?)`).run(id,cofounderEmail,hashPassword(randomBytes(20).toString('base64url')),'Sapphire Lead Cofounder','Cofounder',timestamp,timestamp,timestamp);
      db.prepare(`INSERT INTO user_preferences (user_id,theme,compact_mode,email_notifications,desktop_notifications,daily_digest,updated_at)
        VALUES (?,'dark',0,1,1,1,?)`).run(id,timestamp);
      cofounder={id};
    }
    const visible = new Set(['founder@sapphirelead.com',cofounderEmail]);
    const credentials = [];
    for (const user of db.prepare('SELECT id,email,role FROM users').all()) {
      const password = `${randomBytes(15).toString('base64url')}!7a`;
      db.prepare('UPDATE users SET password_hash=?,updated_at=? WHERE id=?').run(hashPassword(password),nowIso(),user.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
      if (visible.has(user.email)) credentials.push({ email:user.email, role:user.role, password });
    }
    output(values.json ? credentials : `All seeded passwords rotated and all sessions revoked.\n${credentials.map((item)=>`${item.role}: ${item.email} / ${item.password}`).join('\n')}`);
  } else {
    output(`Sapphire OS administrator CLI

Commands:
  npm run admin -- users [--json]
  npm run admin -- stats [--json]
  npm run admin -- integrity [--json]
  npm run admin -- reset-password --email founder@sapphirelead.com --password '12+ character password'
  npm run admin -- set-active --email user@sapphirelead.com --active false
  npm run admin -- backup [--month YYYY-MM] [--suffix manual]
  npm run admin -- secure-preview

The CLI uses SAPPHIRE_DB_PATH and SAPPHIRE_BACKUP_DIR from the environment.`);
  }
} catch (error) {
  process.stderr.write(`Administrator command failed: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  db.close();
}
