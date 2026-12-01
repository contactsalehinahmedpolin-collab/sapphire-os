import {
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { EXECUTIVE_ROLES, MANAGER_ROLES, PEOPLE_ADMIN_ROLES, ROLE } from './config.mjs';

const SCRYPT_OPTIONS = Object.freeze({ N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

export function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, SCRYPT_OPTIONS);
  return `scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

export function verifyPassword(password, encoded) {
  try {
    const [scheme, saltEncoded, expectedEncoded] = String(encoded).split('$');
    if (scheme !== 'scrypt' || !saltEncoded || !expectedEncoded) return false;
    const salt = Buffer.from(saltEncoded, 'base64url');
    const expected = Buffer.from(expectedEncoded, 'base64url');
    const actual = scryptSync(password, salt, expected.length, SCRYPT_OPTIONS);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function digestToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function createSession(db, userId, ttlMs) {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  db.prepare(`
    INSERT INTO sessions (id, user_id, expires_at, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(digestToken(token), userId, expiresAt, now.toISOString(), now.toISOString());
  return { token, expiresAt };
}

export function deleteSession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(digestToken(token));
}

export function findSessionUser(db, token) {
  if (!token) return null;
  const now = new Date().toISOString();
  const row = db.prepare(`
    SELECT
      u.id, u.email, u.name, u.title, u.role, u.department_id AS departmentId,
      d.name AS departmentName, u.avatar_url AS avatarUrl, u.phone, u.timezone,
      u.availability, u.status_message AS statusMessage, u.last_seen_at AS lastSeenAt,
      s.expires_at AS sessionExpiresAt
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN departments d ON d.id = u.department_id
    WHERE s.id = ? AND s.expires_at > ? AND u.active = 1
  `).get(digestToken(token), now);
  if (!row) return null;
  db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, digestToken(token));
  db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, row.id);
  return row;
}

export function isExecutive(user) {
  return Boolean(user && EXECUTIVE_ROLES.includes(user.role));
}

export function isManager(user) {
  return Boolean(user && MANAGER_ROLES.includes(user.role));
}

export function isPeopleAdmin(user) {
  return Boolean(user && PEOPLE_ADMIN_ROLES.includes(user.role));
}

export function hasPermission(user, permission) {
  if (!user) return false;
  if (user.role === ROLE.FOUNDER) return true;
  const permissions = {
    'audit:read': isExecutive(user),
    'backup:manage': false,
    'department:manage': isPeopleAdmin(user) || user.role === ROLE.OPERATIONS_MANAGER,
    'project:manage': isManager(user),
    'report:generate': isManager(user) || user.role === ROLE.HR,
    'task:assign': isManager(user),
    'user:manage': isPeopleAdmin(user),
  };
  return Boolean(permissions[permission]);
}

export function canManageTask(user, task) {
  if (!user || !task) return false;
  if (isExecutive(user)) return true;
  if (task.ownerId === user.id || task.createdBy === user.id) return true;
  if (isManager(user)) {
    return !user.departmentId || !task.departmentId || task.departmentId === user.departmentId;
  }
  return false;
}

export function publicUser(user) {
  if (!user) return null;
  const { passwordHash: _passwordHash, ...safe } = user;
  return safe;
}

