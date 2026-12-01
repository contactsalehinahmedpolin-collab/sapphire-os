export const TASK_SELECT = `
  SELECT t.id, t.title, t.description, t.priority,
    t.owner_id AS ownerId, owner.name AS ownerName, owner.avatar_url AS ownerAvatar,
    t.department_id AS departmentId, d.name AS departmentName, d.color AS departmentColor,
    t.project_id AS projectId, p.name AS projectName, p.project_key AS projectKey,
    t.status, t.deadline, t.planned_date AS plannedDate, t.estimate_minutes AS estimateMinutes,
    t.created_by AS createdBy, creator.name AS createdByName,
    t.completed_at AS completedAt, t.blocked_reason AS blockedReason,
    t.archived_at AS archivedAt, t.created_at AS createdAt, t.updated_at AS updatedAt,
    (SELECT COUNT(*) FROM task_comments c WHERE c.task_id = t.id) AS commentCount
  FROM tasks t
  JOIN users owner ON owner.id = t.owner_id
  JOIN users creator ON creator.id = t.created_by
  LEFT JOIN departments d ON d.id = t.department_id
  LEFT JOIN projects p ON p.id = t.project_id
`;

export function getTask(db, id) {
  const row = db.prepare(`${TASK_SELECT} WHERE t.id = ?`).get(id);
  return row ? { ...row, estimateMinutes: Number(row.estimateMinutes), commentCount: Number(row.commentCount) } : null;
}

export function getUser(db, id) {
  const row = db.prepare(`
    SELECT u.id, u.email, u.name, u.title, u.role, u.department_id AS departmentId,
      d.name AS departmentName, d.color AS departmentColor, u.avatar_url AS avatarUrl,
      u.phone, u.timezone, u.availability, u.status_message AS statusMessage,
      u.last_seen_at AS lastSeenAt, u.active, u.created_at AS createdAt, u.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM tasks t WHERE t.owner_id = u.id AND t.status NOT IN ('Completed', 'Cancelled', 'Archived')) AS workload,
      (SELECT COUNT(*) FROM tasks t WHERE t.owner_id = u.id AND t.status = 'Completed' AND date(t.completed_at) = date('now')) AS todayCompleted,
      (SELECT COUNT(*) FROM tasks t WHERE t.owner_id = u.id AND t.status = 'Completed' AND date(t.completed_at) >= date('now', '-6 days')) AS weeklyCompleted,
      (SELECT t2.title FROM tasks t2 WHERE t2.owner_id = u.id AND t2.status = 'In Progress' ORDER BY t2.updated_at DESC LIMIT 1) AS currentTask
    FROM users u LEFT JOIN departments d ON d.id = u.department_id
    WHERE u.id = ?
  `).get(id);
  if (!row) return null;
  const todayCompleted = Number(row.todayCompleted);
  const weeklyCompleted = Number(row.weeklyCompleted);
  return {
    ...row,
    active: Boolean(row.active),
    workload: Number(row.workload),
    todayCompleted,
    weeklyCompleted,
    todayScore: Math.min(100, todayCompleted * 25),
    weeklyScore: Math.min(100, weeklyCompleted * 12),
  };
}

export function getActivity(db, { limit = 50, before = null } = {}) {
  const where = before ? 'WHERE a.created_at < ?' : '';
  const rows = db.prepare(`
    SELECT a.id, a.type, a.actor_id AS actorId, u.name AS actorName, u.avatar_url AS actorAvatar,
      a.subject_type AS subjectType, a.subject_id AS subjectId, a.message,
      a.metadata_json AS metadataJson, a.created_at AS createdAt
    FROM activity_events a LEFT JOIN users u ON u.id = a.actor_id
    ${where} ORDER BY a.created_at DESC LIMIT ?
  `).all(...(before ? [before, limit] : [limit]));
  return rows.map(({ metadataJson, ...row }) => {
    try { return { ...row, metadata: JSON.parse(metadataJson) }; } catch { return { ...row, metadata: {} }; }
  });
}

export function getNotifications(db, userId, { limit = 50, unreadOnly = false } = {}) {
  return db.prepare(`
    SELECT id, type, title, body, target_type AS targetType, target_id AS targetId,
      read_at AS readAt, created_at AS createdAt
    FROM notifications WHERE user_id = ? ${unreadOnly ? 'AND read_at IS NULL' : ''}
    ORDER BY created_at DESC LIMIT ?
  `).all(userId, limit).map((row) => ({ ...row, isRead: Boolean(row.readAt) }));
}

export function getPreferences(db, userId) {
  const row = db.prepare(`
    SELECT theme, compact_mode AS compactMode, email_notifications AS emailNotifications,
      desktop_notifications AS desktopNotifications, daily_digest AS dailyDigest,
      updated_at AS updatedAt FROM user_preferences WHERE user_id = ?
  `).get(userId);
  if (!row) return null;
  return {
    ...row,
    compactMode: Boolean(row.compactMode),
    emailNotifications: Boolean(row.emailNotifications),
    desktopNotifications: Boolean(row.desktopNotifications),
    dailyDigest: Boolean(row.dailyDigest),
  };
}

export function getOrganizationSettings(db) {
  const settings = {};
  for (const row of db.prepare('SELECT key, value_json AS valueJson, updated_at AS updatedAt FROM organization_settings').all()) {
    try { settings[row.key] = { ...JSON.parse(row.valueJson), updatedAt: row.updatedAt }; } catch { settings[row.key] = {}; }
  }
  return settings;
}

export function getDashboard(db) {
  const stats = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM users WHERE active = 1 AND availability != 'Offline' AND last_seen_at >= datetime('now', '-15 minutes')) AS employeesOnline,
      (SELECT COUNT(DISTINCT owner_id) FROM tasks WHERE status = 'In Progress') AS employeesWorking,
      (SELECT COUNT(DISTINCT owner_id) FROM tasks WHERE status = 'Blocked') AS employeesBlocked,
      (SELECT COUNT(*) FROM tasks WHERE status = 'Completed' AND date(completed_at) = date('now')) AS completedToday,
      (SELECT COUNT(*) FROM tasks WHERE deadline < date('now') AND status NOT IN ('Completed', 'Cancelled', 'Archived')) AS delayedTasks,
      (SELECT COUNT(*) FROM projects WHERE status = 'Active' AND health IN ('At Risk', 'Off Track')) AS projectsAtRisk,
      (SELECT COUNT(*) FROM tasks WHERE status NOT IN ('Cancelled', 'Archived')) AS totalTasks,
      (SELECT COUNT(*) FROM tasks WHERE status = 'Completed') AS totalCompleted
  `).get();
  const totalTasks = Number(stats.totalTasks || 0);
  const totalCompleted = Number(stats.totalCompleted || 0);
  const departments = db.prepare(`
    SELECT d.id, d.name, d.color,
      COUNT(DISTINCT u.id) AS employeeCount,
      COUNT(DISTINCT t.id) AS taskCount,
      COUNT(DISTINCT CASE WHEN t.status = 'Completed' THEN t.id END) AS completedCount,
      COUNT(DISTINCT CASE WHEN t.status = 'Blocked' THEN t.id END) AS blockedCount
    FROM departments d
    LEFT JOIN users u ON u.department_id = d.id AND u.active = 1
    LEFT JOIN tasks t ON t.department_id = d.id AND t.status NOT IN ('Cancelled', 'Archived')
    GROUP BY d.id ORDER BY d.name
  `).all().map((row) => ({
    ...row,
    employeeCount: Number(row.employeeCount), taskCount: Number(row.taskCount),
    completedCount: Number(row.completedCount), blockedCount: Number(row.blockedCount),
  }));
  const projectsAtRisk = db.prepare(`
    SELECT p.id, p.name, p.project_key AS projectKey, p.health, p.progress, p.due_date AS dueDate,
      u.name AS ownerName FROM projects p LEFT JOIN users u ON u.id = p.owner_id
    WHERE p.status = 'Active' AND p.health IN ('At Risk', 'Off Track') ORDER BY p.due_date
  `).all();
  return {
    stats: {
      employeesOnline: Number(stats.employeesOnline || 0),
      employeesWorking: Number(stats.employeesWorking || 0),
      employeesBlocked: Number(stats.employeesBlocked || 0),
      completedToday: Number(stats.completedToday || 0),
      delayedTasks: Number(stats.delayedTasks || 0),
      projectsAtRisk: Number(stats.projectsAtRisk || 0),
      overallProductivity: totalTasks ? Math.round((totalCompleted / totalTasks) * 100) : 0,
    },
    departments,
    projectsAtRiskList: projectsAtRisk,
    recentActivity: getActivity(db, { limit: 15 }),
  };
}

