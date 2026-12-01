export function escapeHTML(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export const esc = escapeHTML;

export function initials(name = 'Sapphire User') {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');
}

export function clamp(value, min = 0, max = 100) {
  return Math.min(max, Math.max(min, Number(value) || 0));
}

export function isoDate(date = new Date()) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

export function sameDay(value, date = new Date()) {
  if (!value) return false;
  return isoDate(new Date(value)) === isoDate(date);
}

export function isTomorrow(value) {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return sameDay(value, tomorrow);
}

export function formatDate(value, options = {}) {
  if (!value) return 'No date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  if (sameDay(value)) return 'Today';
  if (isTomorrow(value)) return 'Tomorrow';
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(value, yesterday)) return 'Yesterday';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(options.year ? { year: 'numeric' } : {}),
  }).format(date);
}

export function formatFullDate(value) {
  const date = value ? new Date(value) : new Date();
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

export function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
}

export function relativeTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  const units = [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['week', 604_800],
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
  ];
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, amount] of units) {
    if (Math.abs(seconds) >= amount) return formatter.format(Math.round(seconds / amount), unit);
  }
  return 'just now';
}

export function normalizeStatus(value = 'todo') {
  const status = String(value).toLowerCase().replaceAll(' ', '_').replaceAll('-', '_');
  const aliases = {
    pending: 'todo',
    open: 'todo',
    active: 'in_progress',
    doing: 'in_progress',
    done: 'completed',
    complete: 'completed',
    canceled: 'cancelled',
  };
  return aliases[status] || status;
}

export function statusLabel(value = 'todo') {
  return normalizeStatus(value)
    .split('_')
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(' ');
}

export function normalizePresence(value = 'offline') {
  const status = String(value).toLowerCase().replaceAll(' ', '_').replaceAll('-', '_');
  if (status === 'needs_help') return 'blocked';
  return status;
}

export function presenceLabel(value = 'offline') {
  const presence = normalizePresence(value);
  if (presence === 'in_meeting') return 'In meeting';
  if (presence === 'blocked') return 'Needs help';
  return presence[0]?.toUpperCase() + presence.slice(1);
}

export function normalizePriority(value = 'medium') {
  const priority = String(value).toLowerCase();
  return ['low', 'medium', 'high', 'urgent'].includes(priority) ? priority : 'medium';
}

export function taskFrom(raw = {}) {
  return {
    ...raw,
    id: raw.id ?? raw.taskId ?? raw.task_id,
    title: raw.title || 'Untitled task',
    description: raw.description || '',
    status: normalizeStatus(raw.status),
    priority: normalizePriority(raw.priority),
    ownerId: raw.ownerId ?? raw.owner_id ?? raw.assigneeId ?? raw.assignee_id,
    departmentId: raw.departmentId ?? raw.department_id,
    projectId: raw.projectId ?? raw.project_id,
    createdById: raw.createdById ?? raw.createdBy ?? raw.created_by ?? raw.created_by_id,
    deadline: raw.deadline ?? raw.dueDate ?? raw.due_date ?? null,
    plannedDate: raw.plannedDate ?? raw.planned_date ?? raw.deadline ?? null,
    estimate: raw.estimate ?? raw.estimateMinutes ?? raw.estimate_minutes ?? raw.timeEstimate ?? raw.time_estimate ?? '',
    createdAt: raw.createdAt ?? raw.created_at ?? null,
    completedAt: raw.completedAt ?? raw.completed_at ?? raw.completedDate ?? null,
    comments: Array.isArray(raw.comments) ? raw.comments : [],
    blockerReason: raw.blockerReason ?? raw.blocker_reason ?? raw.blockedReason ?? raw.blocked_reason ?? '',
    isFocus: Boolean(raw.isFocus ?? raw.is_focus),
  };
}

export function userFrom(raw = {}) {
  return {
    ...raw,
    id: raw.id ?? raw.userId ?? raw.user_id,
    name: raw.name || [raw.firstName, raw.lastName].filter(Boolean).join(' ') || raw.email || 'Team member',
    email: raw.email || '',
    role: raw.role || raw.jobTitle || raw.job_title || 'Member',
    departmentId: raw.departmentId ?? raw.department_id,
    avatar: raw.avatar ?? raw.avatarUrl ?? raw.avatar_url ?? '',
    presence: normalizePresence(raw.availability ?? raw.presence ?? raw.status ?? 'offline'),
    currentTaskId: raw.currentTaskId ?? raw.current_task_id,
    workload: clamp(raw.workload ?? raw.workloadPercent ?? raw.workload_percent ?? 0),
    todayScore: clamp(raw.todayScore ?? raw.today_score ?? raw.todayProgress ?? 0),
    weeklyScore: clamp(raw.weeklyScore ?? raw.weekly_score ?? raw.weeklyProgress ?? 0),
    active: raw.active !== false,
  };
}

export function departmentFrom(raw = {}) {
  return {
    ...raw,
    id: raw.id ?? raw.departmentId ?? raw.department_id,
    name: raw.name || 'Department',
    description: raw.description || '',
    managerId: raw.managerId ?? raw.manager_id,
  };
}

export function projectFrom(raw = {}) {
  return {
    ...raw,
    id: raw.id ?? raw.projectId ?? raw.project_id,
    name: raw.name || 'Untitled project',
    description: raw.description || '',
    ownerId: raw.ownerId ?? raw.owner_id,
    departmentId: raw.departmentId ?? raw.department_id,
    status: normalizeStatus(raw.status || 'in_progress'),
    health: String(raw.health || raw.risk || 'on_track').toLowerCase().replaceAll(' ', '_'),
    deadline: raw.deadline ?? raw.dueDate ?? raw.due_date ?? null,
    progress: clamp(raw.progress ?? raw.progressPercent ?? raw.progress_percent ?? 0),
  };
}

export function normalizeBootstrap(raw = {}, fallbackUser = null) {
  const source = raw.data && typeof raw.data === 'object' ? raw.data : raw;
  const user = userFrom(source.user || source.me || fallbackUser || {});
  return {
    user,
    permissions: source.permissions || fallbackUser?.permissions || {},
    tasks: (source.tasks || []).map(taskFrom),
    users: (source.users || source.people || []).map(userFrom),
    departments: (source.departments || []).map(departmentFrom),
    projects: (source.projects || []).map(projectFrom),
    activity: source.activity || source.activities || [],
    notifications: source.notifications || [],
    reports: source.reports || [],
    audit: source.audit || source.auditLog || source.audit_log || [],
    stats: source.stats || source.dashboard?.stats || source.metrics || {},
    calendarEvents: source.calendarEvents || source.calendar_events || source.calendar || source.events || [],
    preferences: source.preferences || user.preferences || {},
    company: source.company || { name: 'Sapphire Lead' },
    swarm: source.swarm || null,
  };
}

export function roleLevel(user = {}, permissions = {}) {
  if (permissions.admin || permissions.manageWorkspace) return 'admin';
  if (permissions.manageTasks || permissions.manageTeam || permissions.viewCompanyReports) return 'manager';
  const role = String(user.role || '').toLowerCase();
  if (['founder', 'ceo', 'coo', 'cto', 'hr', 'administrator', 'admin'].some((name) => role.includes(name))) return 'admin';
  if (['manager', 'lead', 'head', 'project manager'].some((name) => role.includes(name))) return 'manager';
  return 'member';
}

export function isOverdue(task) {
  if (!task.deadline || ['completed', 'cancelled', 'archived'].includes(normalizeStatus(task.status))) return false;
  const due = new Date(task.deadline);
  due.setHours(23, 59, 59, 999);
  return due.getTime() < Date.now();
}

export function percentage(completed, total) {
  return total ? Math.round((completed / total) * 100) : 0;
}

export function groupBy(items, keyFn) {
  return items.reduce((groups, item) => {
    const key = keyFn(item);
    (groups[key] ||= []).push(item);
    return groups;
  }, {});
}

export function formToObject(form) {
  return Object.fromEntries(new FormData(form).entries());
}

export function uniqueId(prefix = 'ui') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
