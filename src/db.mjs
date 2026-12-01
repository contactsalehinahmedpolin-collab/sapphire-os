import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.mjs';

export const nowIso = () => new Date().toISOString();
export const newId = (prefix) => `${prefix}_${randomUUID().replaceAll('-', '')}`;

function dateOffset(days) {
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function openDatabase(databasePath) {
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true });
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  migrate(db);
  migrateBlockedAvailability(db);
  seed(db);
  seedOperations(db);
  purgeExpiredSessions(db);
  return db;
}

function seedOperations(db) {
  if (db.prepare("SELECT value FROM app_meta WHERE key = 'operations_seeded'").get()) return;
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('operations_seeded', '1')").run();
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#38bdf8',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      title TEXT NOT NULL,
      role TEXT NOT NULL,
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      avatar_url TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      availability TEXT NOT NULL DEFAULT 'Offline'
        CHECK (availability IN ('Available', 'Busy', 'In Meeting', 'Offline', 'Blocked')),
      status_message TEXT NOT NULL DEFAULT '',
      last_seen_at TEXT,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark', 'light', 'system')),
      compact_mode INTEGER NOT NULL DEFAULT 0 CHECK (compact_mode IN (0, 1)),
      email_notifications INTEGER NOT NULL DEFAULT 1 CHECK (email_notifications IN (0, 1)),
      desktop_notifications INTEGER NOT NULL DEFAULT 1 CHECK (desktop_notifications IN (0, 1)),
      daily_digest INTEGER NOT NULL DEFAULT 1 CHECK (daily_digest IN (0, 1)),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS organization_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      project_key TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Active'
        CHECK (status IN ('Planned', 'Active', 'On Hold', 'Completed', 'Cancelled', 'Archived')),
      health TEXT NOT NULL DEFAULT 'On Track'
        CHECK (health IN ('On Track', 'At Risk', 'Off Track')),
      owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      start_date TEXT,
      due_date TEXT,
      progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'Medium'
        CHECK (priority IN ('Low', 'Medium', 'High', 'Urgent')),
      owner_id TEXT NOT NULL REFERENCES users(id),
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'Todo'
        CHECK (status IN ('Todo', 'In Progress', 'Review', 'Completed', 'Blocked', 'Cancelled', 'Archived')),
      deadline TEXT,
      planned_date TEXT,
      estimate_minutes INTEGER NOT NULL DEFAULT 0 CHECK (estimate_minutes >= 0),
      created_by TEXT NOT NULL REFERENCES users(id),
      completed_at TEXT,
      blocked_reason TEXT NOT NULL DEFAULT '',
      archived_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_comments (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_events (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      message TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT,
      ip_address TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      target_type TEXT,
      target_id TEXT,
      read_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS calendar_events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL DEFAULT 'Meeting'
        CHECK (event_type IN ('Meeting', 'Deadline', 'Review', 'Company', 'Focus')),
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      all_day INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
      location TEXT NOT NULL DEFAULT '',
      meeting_url TEXT NOT NULL DEFAULT '',
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      organizer_id TEXT NOT NULL REFERENCES users(id),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS event_attendees (
      event_id TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      response TEXT NOT NULL DEFAULT 'Pending'
        CHECK (response IN ('Pending', 'Accepted', 'Declined')),
      PRIMARY KEY (event_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS daily_updates (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      update_date TEXT NOT NULL,
      yesterday TEXT NOT NULL DEFAULT '',
      today TEXT NOT NULL DEFAULT '',
      tomorrow TEXT NOT NULL DEFAULT '',
      blockers TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (user_id, update_date)
    );

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      period_type TEXT NOT NULL CHECK (period_type IN ('daily', 'weekly', 'monthly')),
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'deterministic',
      provider_error TEXT NOT NULL DEFAULT '',
      generated_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'Onboarding' CHECK (status IN ('Lead','Onboarding','Active','At Risk','Paused','Churned')),
      health INTEGER NOT NULL DEFAULT 80 CHECK (health BETWEEN 0 AND 100),
      monthly_revenue REAL NOT NULL DEFAULT 0, next_milestone TEXT NOT NULL DEFAULT '',
      next_milestone_date TEXT, notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attendance (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_id TEXT REFERENCES calendar_events(id) ON DELETE SET NULL, attendance_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Present','Late','Absent','Excused')),
      reason TEXT NOT NULL DEFAULT '', approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1)),
      minutes_late INTEGER NOT NULL DEFAULT 0, recorded_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
      UNIQUE(user_id, event_id, attendance_date)
    );

    CREATE TABLE IF NOT EXISTS meeting_notes (
      id TEXT PRIMARY KEY, event_id TEXT REFERENCES calendar_events(id) ON DELETE SET NULL,
      title TEXT NOT NULL, meeting_date TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'Manual',
      recording_url TEXT NOT NULL DEFAULT '', transcript TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '',
      decisions TEXT NOT NULL DEFAULT '', action_items TEXT NOT NULL DEFAULT '', risks TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS knowledge_items (
      id TEXT PRIMARY KEY, item_type TEXT NOT NULL CHECK (item_type IN ('SOP','Policy','Decision','Template','Process')),
      title TEXT NOT NULL, department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      owner_id TEXT REFERENCES users(id) ON DELETE SET NULL, status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Active','Needs Review','Archived')),
      content TEXT NOT NULL DEFAULT '', review_date TEXT, tags TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kpi_entries (
      id TEXT PRIMARY KEY, metric TEXT NOT NULL, category TEXT NOT NULL, owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      period TEXT NOT NULL, target REAL NOT NULL DEFAULT 0, actual REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'number', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(metric, owner_id, period)
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_owner_status ON tasks(owner_id, status);
    CREATE INDEX IF NOT EXISTS idx_tasks_department ON tasks(department_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_deadline ON tasks(deadline);
    CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, read_at, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_events_start ON calendar_events(starts_at);
    CREATE INDEX IF NOT EXISTS idx_reports_period ON reports(period_type, period_start, period_end);
    CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(attendance_date);
    CREATE INDEX IF NOT EXISTS idx_meeting_notes_date ON meeting_notes(meeting_date DESC);
    CREATE INDEX IF NOT EXISTS idx_knowledge_status ON knowledge_items(status, item_type);
    CREATE INDEX IF NOT EXISTS idx_kpi_period ON kpi_entries(period, category);

    CREATE TRIGGER IF NOT EXISTS activity_events_immutable_update
    BEFORE UPDATE ON activity_events BEGIN SELECT RAISE(ABORT, 'activity events are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS activity_events_immutable_delete
    BEFORE DELETE ON activity_events BEGIN SELECT RAISE(ABORT, 'activity events are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS audit_logs_immutable_update
    BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit logs are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS audit_logs_immutable_delete
    BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit logs are immutable'); END;
  `);
}

function migrateBlockedAvailability(db) {
  const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'users'").get()?.sql || '';
  if (schema.includes("'Blocked'")) return;

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE users_next (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        title TEXT NOT NULL,
        role TEXT NOT NULL,
        department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
        avatar_url TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
        availability TEXT NOT NULL DEFAULT 'Offline'
          CHECK (availability IN ('Available', 'Busy', 'In Meeting', 'Offline', 'Blocked')),
        status_message TEXT NOT NULL DEFAULT '',
        last_seen_at TEXT,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO users_next
        (id, email, password_hash, name, title, role, department_id, avatar_url, phone, timezone,
         availability, status_message, last_seen_at, active, created_at, updated_at)
      SELECT id, email, password_hash, name, title, role, department_id, avatar_url, phone, timezone,
        availability, status_message, last_seen_at, active, created_at, updated_at
      FROM users;
      DROP TABLE users;
      ALTER TABLE users_next RENAME TO users;
      COMMIT;
    `);
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* The transaction may already be closed. */ }
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }

  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (violations.length) throw new Error('Availability migration left invalid foreign-key references.');
}

function seed(db) {
  if (db.prepare("SELECT value FROM app_meta WHERE key = 'seed_version'").get()) return;

  const timestamp = nowIso();
  const passwordHash = hashPassword(process.env.SAPPHIRE_SEED_PASSWORD || 'Sapphire2026!');
  const departments = [
    ['dep_exec', 'Executive', 'executive', 'Company strategy and leadership', '#22d3ee'],
    ['dep_ops', 'Operations', 'operations', 'Delivery systems and internal operations', '#38bdf8'],
    ['dep_eng', 'Engineering', 'engineering', 'Product and technology', '#6366f1'],
    ['dep_creative', 'Creative', 'creative', 'Design, video, and content', '#a78bfa'],
    ['dep_growth', 'Growth', 'growth', 'Marketing and demand generation', '#f59e0b'],
    ['dep_sales', 'Sales', 'sales', 'Pipeline and partnerships', '#10b981'],
    ['dep_success', 'Client Success', 'client-success', 'Onboarding and account outcomes', '#14b8a6'],
    ['dep_people', 'People & Culture', 'people-culture', 'People operations', '#f472b6'],
  ];
  const users = [
    ['usr_founder', 'founder@sapphirelead.com', 'Amina Rahman', 'Founder', 'Founder', 'dep_exec', 'Available', 'Building the next chapter'],
    ['usr_cofounder', 'cofounder@sapphirelead.com', 'Sapphire Lead Cofounder', 'Cofounder', 'Founder', 'dep_exec', 'Available', 'Building Sapphire Lead'],
    ['usr_ceo', 'nabil@sapphirelead.com', 'Nabil Chowdhury', 'Chief Executive Officer', 'CEO', 'dep_exec', 'Busy', 'Quarterly planning'],
    ['usr_coo', 'farah@sapphirelead.com', 'Farah Karim', 'Chief Operating Officer', 'COO', 'dep_ops', 'Available', 'Delivery review'],
    ['usr_cto', 'tarek@sapphirelead.com', 'Tarek Hossain', 'Chief Technology Officer', 'CTO', 'dep_eng', 'In Meeting', 'Platform architecture'],
    ['usr_pm', 'mahfouz@sapphirelead.com', 'Mahfouz Alam', 'Project Manager', 'Project Manager', 'dep_ops', 'Available', 'Sprint coordination'],
    ['usr_member', 'member@sapphirelead.com', 'Rayhan Ahmed', 'Senior Frontend Developer', 'Developer', 'dep_eng', 'Available', 'Dashboard polish'],
    ['usr_designer', 'maya@sapphirelead.com', 'Maya Islam', 'Product Designer', 'Designer', 'dep_creative', 'Busy', 'Design system'],
    ['usr_marketing', 'sadia@sapphirelead.com', 'Sadia Noor', 'Growth Strategist', 'Marketing', 'dep_growth', 'Available', 'Campaign review'],
    ['usr_sales', 'omar@sapphirelead.com', 'Omar Khan', 'Sales Lead', 'Sales', 'dep_sales', 'In Meeting', 'Client calls'],
    ['usr_success', 'lina@sapphirelead.com', 'Lina Akter', 'Client Success Manager', 'Client Success', 'dep_success', 'Available', 'Onboarding clients'],
    ['usr_hr', 'nadia@sapphirelead.com', 'Nadia Sultana', 'People Operations Lead', 'HR', 'dep_people', 'Available', 'Team pulse'],
    ['usr_intern', 'intern@sapphirelead.com', 'Ishraq Hasan', 'Operations Intern', 'Intern', 'dep_ops', 'Offline', ''],
  ];
  const projects = [
    ['prj_os', 'Sapphire OS Launch', 'SOS', 'Daily operating system for the entire company', 'Active', 'On Track', 'usr_cto', 'dep_eng', dateOffset(-18), dateOffset(24), 68, 'usr_founder'],
    ['prj_mortgage', 'Mortgage Growth Engine', 'MGE', 'Acquisition system for mortgage partners', 'Active', 'At Risk', 'usr_marketing', 'dep_growth', dateOffset(-30), dateOffset(7), 51, 'usr_founder'],
    ['prj_onboarding', 'Client Onboarding 2.0', 'CO2', 'A faster and clearer onboarding experience', 'Active', 'On Track', 'usr_success', 'dep_success', dateOffset(-12), dateOffset(18), 42, 'usr_coo'],
    ['prj_brand', 'Sapphire Brand Refresh', 'SBR', 'Premium visual system across every touchpoint', 'Active', 'On Track', 'usr_designer', 'dep_creative', dateOffset(-8), dateOffset(31), 35, 'usr_founder'],
  ];
  const tasks = [
    ['tsk_01', 'Ship live company dashboard', 'Connect operational metrics to the premium dashboard.', 'Urgent', 'usr_member', 'dep_eng', 'prj_os', 'In Progress', dateOffset(2), dateOffset(0), 360, 'usr_cto', null, ''],
    ['tsk_02', 'Finalize design system tokens', 'Lock spacing, typography, and semantic color tokens.', 'High', 'usr_designer', 'dep_creative', 'prj_os', 'Review', dateOffset(1), dateOffset(0), 240, 'usr_cto', null, ''],
    ['tsk_03', 'Review campaign landing page', 'Approve positioning and final offer hierarchy.', 'High', 'usr_marketing', 'dep_growth', 'prj_mortgage', 'Blocked', dateOffset(-1), dateOffset(0), 120, 'usr_pm', null, 'Waiting for compliance feedback'],
    ['tsk_04', 'Prepare weekly delivery brief', 'Summarize milestones, risks, and decisions.', 'Medium', 'usr_pm', 'dep_ops', 'prj_os', 'Todo', dateOffset(1), dateOffset(1), 90, 'usr_coo', null, ''],
    ['tsk_05', 'Deploy reporting API', 'Publish deterministic reporting endpoints.', 'High', 'usr_cto', 'dep_eng', 'prj_os', 'Completed', dateOffset(-1), dateOffset(-1), 180, 'usr_cto', new Date(Date.now() - 3_600_000).toISOString(), ''],
    ['tsk_06', 'Interview new client cohort', 'Capture onboarding friction from five clients.', 'Medium', 'usr_success', 'dep_success', 'prj_onboarding', 'In Progress', dateOffset(3), dateOffset(0), 210, 'usr_coo', null, ''],
    ['tsk_07', 'Qualify priority mortgage leads', 'Review intent and book follow-up meetings.', 'Urgent', 'usr_sales', 'dep_sales', 'prj_mortgage', 'In Progress', dateOffset(0), dateOffset(0), 240, 'usr_founder', null, ''],
    ['tsk_08', 'Publish founder insight post', 'Turn the operating-system thesis into a short post.', 'Medium', 'usr_marketing', 'dep_growth', 'prj_brand', 'Completed', dateOffset(0), dateOffset(0), 75, 'usr_founder', new Date(Date.now() - 7_200_000).toISOString(), ''],
    ['tsk_09', 'Run team pulse review', 'Summarize themes and action items.', 'Low', 'usr_hr', 'dep_people', null, 'Todo', dateOffset(4), dateOffset(1), 60, 'usr_coo', null, ''],
    ['tsk_10', 'Document API conventions', 'Capture request, response, and error standards.', 'Medium', 'usr_member', 'dep_eng', 'prj_os', 'Completed', dateOffset(-2), dateOffset(-2), 120, 'usr_cto', new Date(Date.now() - 86_400_000).toISOString(), ''],
    ['tsk_11', 'Create onboarding progress view', 'Give client success one place to spot delays.', 'High', 'usr_member', 'dep_eng', 'prj_onboarding', 'Todo', dateOffset(5), dateOffset(1), 300, 'usr_pm', null, ''],
    ['tsk_12', 'Edit Sapphire launch reel', 'Produce a concise product reveal cut.', 'High', 'usr_designer', 'dep_creative', 'prj_brand', 'In Progress', dateOffset(3), dateOffset(1), 270, 'usr_pm', null, ''],
  ];

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertDepartment = db.prepare(`INSERT INTO departments
      (id, name, slug, description, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const department of departments) insertDepartment.run(...department, timestamp, timestamp);

    const insertUser = db.prepare(`INSERT INTO users
      (id, email, password_hash, name, title, role, department_id, availability, status_message, last_seen_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const [id, email, name, title, role, departmentId, availability, status] of users) {
      insertUser.run(id, email, passwordHash, name, title, role, departmentId, availability, status, timestamp, timestamp, timestamp);
      db.prepare(`INSERT INTO user_preferences
        (user_id, theme, compact_mode, email_notifications, desktop_notifications, daily_digest, updated_at)
        VALUES (?, 'dark', 0, 1, 1, 1, ?)`)
        .run(id, timestamp);
    }

    const insertSetting = db.prepare(`INSERT INTO organization_settings
      (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)`);
    insertSetting.run('workspace', JSON.stringify({
      name: 'Sapphire OS',
      companyName: 'Sapphire Lead',
      timezone: 'Asia/Shanghai',
      weekStartsOn: 'monday',
      dateFormat: 'MMM d, yyyy',
    }), 'usr_founder', timestamp);
    insertSetting.run('reporting', JSON.stringify({ dailyHour: 18, weeklyDay: 'friday', monthlyBackup: true }), 'usr_founder', timestamp);

    const insertProject = db.prepare(`INSERT INTO projects
      (id, name, project_key, description, status, health, owner_id, department_id, start_date, due_date, progress, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const project of projects) insertProject.run(...project, timestamp, timestamp);

    const insertTask = db.prepare(`INSERT INTO tasks
      (id, title, description, priority, owner_id, department_id, project_id, status, deadline, planned_date,
       estimate_minutes, created_by, completed_at, blocked_reason, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const task of tasks) insertTask.run(...task, timestamp, timestamp);

    db.prepare(`INSERT INTO task_comments (id, task_id, author_id, body, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run('cmt_seed_1', 'tsk_02', 'usr_cto', 'Typography and focus states look excellent. Please verify mobile spacing.', timestamp, timestamp);

    const insertActivity = db.prepare(`INSERT INTO activity_events
      (id, type, actor_id, subject_type, subject_id, message, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const activities = [
      ['act_seed_1', 'task.completed', 'usr_cto', 'task', 'tsk_05', 'Tarek deployed the reporting API', '{}', new Date(Date.now() - 3_600_000).toISOString()],
      ['act_seed_2', 'task.completed', 'usr_marketing', 'task', 'tsk_08', 'Sadia published the founder insight post', '{}', new Date(Date.now() - 7_200_000).toISOString()],
      ['act_seed_3', 'task.updated', 'usr_designer', 'task', 'tsk_02', 'Maya moved design system tokens to review', '{}', new Date(Date.now() - 10_800_000).toISOString()],
      ['act_seed_4', 'project.updated', 'usr_success', 'project', 'prj_onboarding', 'Lina updated Client Onboarding 2.0', '{}', new Date(Date.now() - 14_400_000).toISOString()],
      ['act_seed_5', 'task.blocked', 'usr_marketing', 'task', 'tsk_03', 'Sadia flagged a compliance blocker', '{}', new Date(Date.now() - 18_000_000).toISOString()],
    ];
    for (const activity of activities) insertActivity.run(...activity);

    db.prepare(`INSERT INTO notifications
      (id, user_id, type, title, body, target_type, target_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('ntf_seed_1', 'usr_member', 'Task Assigned', 'New task assigned', 'Create onboarding progress view', 'task', 'tsk_11', timestamp);

    const start = new Date();
    start.setUTCHours(start.getUTCHours() + 2, 0, 0, 0);
    const end = new Date(start.getTime() + 45 * 60 * 1000);
    db.prepare(`INSERT INTO calendar_events
      (id, title, description, event_type, starts_at, ends_at, all_day, location, meeting_url,
       project_id, organizer_id, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('evt_seed_1', 'Sapphire OS delivery review', 'Review launch readiness, blockers, and owner decisions.', 'Review', start.toISOString(), end.toISOString(), 0, 'Strategy Room', '', 'prj_os', 'usr_pm', '', timestamp, timestamp);
    for (const attendee of ['usr_founder', 'usr_cto', 'usr_pm', 'usr_member', 'usr_designer']) {
      db.prepare('INSERT INTO event_attendees (event_id, user_id, response) VALUES (?, ?, ?)')
        .run('evt_seed_1', attendee, attendee === 'usr_member' ? 'Pending' : 'Accepted');
    }

    const insertUpdate = db.prepare(`INSERT INTO daily_updates
      (id, user_id, update_date, yesterday, today, tomorrow, blockers, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    insertUpdate.run('upd_seed_1', 'usr_member', dateOffset(0), 'Documented API conventions.', 'Ship the live dashboard and connect real data.', 'Start the onboarding progress view.', '', timestamp, timestamp);
    insertUpdate.run('upd_seed_2', 'usr_designer', dateOffset(0), 'Completed responsive dashboard concepts.', 'Finalize design system tokens.', 'Polish calendar interactions.', '', timestamp, timestamp);
    insertUpdate.run('upd_seed_3', 'usr_marketing', dateOffset(0), 'Published the founder insight post.', 'Review the mortgage campaign landing page.', 'Prepare creative variants.', 'Waiting for compliance feedback.', timestamp, timestamp);

    db.prepare("INSERT INTO app_meta (key, value) VALUES ('seed_version', '1')").run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function purgeExpiredSessions(db) {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso());
}

export function transaction(db, callback) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = callback();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function addActivity(db, { type, actorId, subjectType, subjectId, message, metadata = {} }) {
  const activity = {
    id: newId('act'),
    type,
    actorId: actorId || null,
    subjectType,
    subjectId,
    message,
    metadata,
    createdAt: nowIso(),
  };
  db.prepare(`INSERT INTO activity_events
    (id, type, actor_id, subject_type, subject_id, message, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(activity.id, activity.type, activity.actorId, activity.subjectType, activity.subjectId,
      activity.message, JSON.stringify(activity.metadata), activity.createdAt);
  return activity;
}

export function addAudit(db, {
  actorId, action, entityType, entityId, before = null, after = null, ipAddress = '',
}) {
  const audit = { id: newId('aud'), createdAt: nowIso() };
  db.prepare(`INSERT INTO audit_logs
    (id, actor_id, action, entity_type, entity_id, before_json, after_json, ip_address, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(audit.id, actorId || null, action, entityType, entityId,
      before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after),
      ipAddress, audit.createdAt);
  return audit;
}

export function addNotification(db, {
  userId, type, title, body = '', targetType = null, targetId = null,
}) {
  const notification = { id: newId('ntf'), createdAt: nowIso() };
  db.prepare(`INSERT INTO notifications
    (id, user_id, type, title, body, target_type, target_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(notification.id, userId, type, title, body, targetType, targetId, notification.createdAt);
  return notification;
}
