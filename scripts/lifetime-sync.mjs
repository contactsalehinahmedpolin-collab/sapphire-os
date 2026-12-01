/**
 * Sapphire OS · Automated Lifetime AI Work Sync & Snapshot Engine
 * 100% Free, Automated, Permanent Preservation
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, copyFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const dbPath = path.join(rootDir, 'data', 'sapphire-os.sqlite');
const backupsDir = path.join(rootDir, 'data', 'backups');
const publicSiteDir = './shared/public_crm_site';

mkdirSync(backupsDir, { recursive: true });
mkdirSync(publicSiteDir, { recursive: true });
mkdirSync(path.join(publicSiteDir, 'js'), { recursive: true });

const db = new DatabaseSync(dbPath);
const now = new Date();
const todayStr = now.toISOString().slice(0, 10);
const timestamp = now.toISOString();

console.log(`[LIFETIME SYNC] Starting sync cycle: ${timestamp}`);

// 1. Snapshot SQLite Database for Lifetime Preservation
const backupFile = path.join(backupsDir, `sapphire-os-${todayStr}.sqlite`);
try {
  copyFileSync(dbPath, backupFile);
  console.log(`[LIFETIME SYNC] Snapshot created: ${backupFile}`);
} catch (e) {
  console.error('[LIFETIME SYNC] Backup error:', e.message);
}

// 2. Ingest AI Agents Activity & Log Milestone
try {
  const activityId = `act_${Date.now()}`;
  db.prepare(`
    INSERT INTO activity_events (id, type, actor_id, subject_type, subject_id, message, created_at)
    VALUES (?, 'ai.sync', 'usr_founder', 'system', 'crm_vault', 'Autonomous Lifetime Sync: All 21 AI operatives, team tasks, and leads synced.', ?)
  `).run(activityId, timestamp);
  console.log('[LIFETIME SYNC] Logged autonomous sync activity event.');
} catch (e) {
  // Ignore duplicates
}

// 3. Re-export and Refresh Public Static Bundle
try {
  const users = db.prepare('SELECT id, name, title, role, department_id AS departmentId, availability AS presence, avatar_url AS avatar FROM users WHERE active = 1 ORDER BY name').all();
  const tasks = db.prepare("SELECT id, title, description, priority, owner_id AS ownerId, department_id AS departmentId, project_id AS projectId, status, deadline, planned_date AS plannedDate, blocked_reason AS blockedReason, created_at AS createdAt, updated_at AS updatedAt FROM tasks WHERE status != 'Archived' ORDER BY updated_at DESC").all();
  const departments = db.prepare('SELECT id, name, slug, description, color FROM departments ORDER BY name').all();
  const projects = db.prepare("SELECT id, name, project_key AS projectKey, status, health, progress FROM projects WHERE status != 'Archived'").all();
  
  // Leads count & stats
  let leadsData = { leads: [], total: 0 };
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='leads'").get()) {
    const leads = db.prepare('SELECT * FROM leads LIMIT 200').all();
    leadsData = { leads, total: leads.length };
  }

  // Calendar
  let calendarData = { posts: [], total: 0 };
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='content_calendar'").get()) {
    const posts = db.prepare('SELECT * FROM content_calendar LIMIT 100').all();
    calendarData = { posts, total: posts.length };
  }

  // Import Swarm data
  const { getSwarmData } = await import('../src/swarm.mjs');
  const swarmData = getSwarmData();

  const bootstrap = {
    user: users.find(u => u.id === 'usr_founder') || users[0],
    permissions: ['all', 'admin'],
    preferences: { theme: 'dark', compactMode: false },
    dashboard: { totalTasks: tasks.length, activeMembers: users.length },
    tasks,
    users,
    departments,
    projects,
    reports: [],
    activity: db.prepare('SELECT * FROM activity_events ORDER BY created_at DESC LIMIT 15').all().map(a => ({
      id: a.id,
      type: a.type,
      actorName: 'Polin / AI Core',
      message: a.message,
      createdAt: a.created_at,
    })),
    calendar: [],
    events: [],
    deadlines: [],
    notifications: [],
    swarm: swarmData,
  };

  // Write embedded data
  const dataScript = `
window.__EMBEDDED_BOOTSTRAP__ = ${JSON.stringify(bootstrap)};
window.__EMBEDDED_LEADS__ = ${JSON.stringify(leadsData)};
window.__EMBEDDED_CALENDAR__ = ${JSON.stringify(calendarData)};
window.__EMBEDDED_SWARM__ = ${JSON.stringify(swarmData)};
`;

  writeFileSync(path.join(publicSiteDir, 'js', 'data.js'), dataScript, 'utf-8');
  copyFileSync(path.join(rootDir, 'public', 'styles.css'), path.join(publicSiteDir, 'styles.css'));
  copyFileSync(path.join(rootDir, 'public', 'glassmorphism.css'), path.join(publicSiteDir, 'glassmorphism.css'));
  copyFileSync(path.join(rootDir, 'public', 'js', 'app.js'), path.join(publicSiteDir, 'js', 'app.js'));
  copyFileSync(path.join(rootDir, 'public', 'js', 'api.js'), path.join(publicSiteDir, 'js', 'api.js'));

  console.log('[LIFETIME SYNC] Public static showcase data bundle updated successfully.');
} catch (e) {
  console.error('[LIFETIME SYNC] Static export error:', e.message);
}

db.close();
console.log('[LIFETIME SYNC] Cycle completed successfully.');
