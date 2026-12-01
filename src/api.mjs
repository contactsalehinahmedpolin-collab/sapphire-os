import { randomBytes } from 'node:crypto';
import {
  canManageTask,
  createSession,
  deleteSession,
  findSessionUser,
  hasPermission,
  isExecutive,
  isManager,
  isPeopleAdmin,
  hashPassword,
  verifyPassword,
} from './auth.mjs';
import { ROLES } from './config.mjs';
import {
  addActivity,
  addAudit,
  addNotification,
  newId,
  nowIso,
  transaction,
} from './db.mjs';
import {
  HttpError,
  RateLimiter,
  clientIp,
  enumValue,
  expiredCookie,
  integerValue,
  optionalDate,
  optionalString,
  parseCookies,
  readJson,
  requiredDateTime,
  requiredString,
  sendJson,
  sessionCookie,
} from './http.mjs';
import { generateReport, hydrateReport, reportCsv } from './reports.mjs';
import { getSwarmData } from './swarm.mjs';
import {
  TASK_SELECT,
  getActivity,
  getDashboard,
  getNotifications,
  getOrganizationSettings,
  getPreferences,
  getTask,
  getUser,
} from './selectors.mjs';

const TASK_STATUSES = ['Todo', 'In Progress', 'Review', 'Completed', 'Blocked', 'Cancelled', 'Archived'];
const TASK_PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'];
const AVAILABILITIES = ['Available', 'Busy', 'In Meeting', 'Offline', 'Blocked'];
const PROJECT_STATUSES = ['Planned', 'Active', 'On Hold', 'Completed', 'Cancelled', 'Archived'];
const PROJECT_HEALTH = ['On Track', 'At Risk', 'Off Track'];
const EVENT_TYPES = ['Meeting', 'Deadline', 'Review', 'Company', 'Focus'];

function idFromPath(match, index = 1) {
  try { return decodeURIComponent(match[index]); } catch { throw new HttpError(400, 'INVALID_URL', 'Invalid resource identifier.'); }
}

function boundedLimit(url, fallback = 50, maximum = 100) {
  const raw = Number.parseInt(url.searchParams.get('limit') || '', 10);
  return Number.isFinite(raw) ? Math.max(1, Math.min(maximum, raw)) : fallback;
}

function boundedOffset(url) {
  const raw = Number.parseInt(url.searchParams.get('offset') || '', 10);
  return Number.isFinite(raw) ? Math.max(0, raw) : 0;
}

function requirePermission(user, permission) {
  if (!hasPermission(user, permission)) throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
}

function requireRecord(record, label = 'Record') {
  if (!record) throw new HttpError(404, 'NOT_FOUND', `${label} not found.`);
  return record;
}

function exists(db, table, id) {
  const allowed = new Set(['users', 'departments', 'projects', 'tasks', 'calendar_events']);
  if (!allowed.has(table)) return false;
  return Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));
}

function bool(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function optionalHttpUrl(value, field) {
  const url = optionalString(value, field, { max: 2000 });
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported protocol');
    return parsed.toString();
  } catch {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be a valid http or https URL.`);
  }
}

function ip(req) {
  return clientIp(req).slice(0, 100);
}

export function createApi({ db, config, events, backups }) {
  const limiter = new RateLimiter();

  return async function handleApi(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (!url.pathname.startsWith('/api/')) return false;

    const rate = limiter.consume(`api:${clientIp(req)}`, 300, 60_000);
    res.setHeader('x-ratelimit-remaining', rate.remaining);
    if (!rate.allowed) {
      res.setHeader('retry-after', rate.retryAfterSeconds);
      throw new HttpError(429, 'RATE_LIMITED', 'Too many requests. Please try again shortly.');
    }

    if (req.method === 'GET' && url.pathname === '/api/health') {
      sendJson(res, 200, { status: 'ok', service: 'Sapphire OS', time: nowIso() });
      return true;
    }

    if (req.method === 'POST' && ['/api/auth/login', '/api/login'].includes(url.pathname)) {
      const loginRate = limiter.consume(`login:${clientIp(req)}`, 8, 15 * 60_000);
      if (!loginRate.allowed) {
        res.setHeader('retry-after', loginRate.retryAfterSeconds);
        throw new HttpError(429, 'LOGIN_RATE_LIMITED', 'Too many login attempts. Try again later.');
      }
      const body = await readJson(req, config.bodyLimitBytes);
      const email = requiredString(body.email, 'email', { max: 254 }).toLowerCase();
      const password = requiredString(body.password, 'password', { min: 8, max: 256 });
      const account = db.prepare(`
        SELECT id, password_hash AS passwordHash FROM users WHERE email = ? COLLATE NOCASE AND active = 1
      `).get(email);
      if (!account || !verifyPassword(password, account.passwordHash)) {
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
      }
      const session = createSession(db, account.id, config.sessionTtlMs);
      const user = getUser(db, account.id);
      addAudit(db, { actorId: account.id, action: 'auth.login', entityType: 'session', entityId: 'self', ipAddress: ip(req) });
      sendJson(res, 200, { user, preferences: getPreferences(db, account.id) }, {
        'set-cookie': sessionCookie(config.sessionCookie, session.token, session.expiresAt, config.secureCookies),
      });
      return true;
    }

    const token = parseCookies(req)[config.sessionCookie];
    const user = findSessionUser(db, token);

    if (req.method === 'POST' && ['/api/auth/logout', '/api/logout'].includes(url.pathname)) {
      if (user) addAudit(db, { actorId: user.id, action: 'auth.logout', entityType: 'session', entityId: 'self', ipAddress: ip(req) });
      deleteSession(db, token);
      sendJson(res, 200, { ok: true }, { 'set-cookie': expiredCookie(config.sessionCookie, config.secureCookies) });
      return true;
    }

    if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    const context = { db, config, events, backups, req, res, url, user };

    if (req.method === 'GET' && ['/api/auth/me', '/api/session', '/api/me'].includes(url.pathname)) {
      sendJson(res, 200, {
        user: getUser(db, user.id),
        preferences: getPreferences(db, user.id),
        permissions: permissionsFor(user),
      });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/bootstrap') return bootstrap(context);
    if (req.method === 'GET' && ['/api/swarm', '/api/v1/swarm'].includes(url.pathname)) {
      sendJson(res, 200, getSwarmData());
      return true;
    }
    if (req.method === 'GET' && ['/api/dashboard', '/api/company-dashboard'].includes(url.pathname)) {
      sendJson(res, 200, { dashboard: getDashboard(db) });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/activity') {
      sendJson(res, 200, { activity: getActivity(db, { limit: boundedLimit(url), before: url.searchParams.get('before') }) });
      return true;
    }
    if (req.method === 'GET' && ['/api/events', '/api/stream'].includes(url.pathname)) {
      events.connect(req, res, user);
      return true;
    }
    if (url.pathname === '/api/search' && req.method === 'GET') return search(context);

    if (url.pathname === '/api/tasks') {
      if (req.method === 'GET') return listTasks(context);
      if (req.method === 'POST') return createTask(context);
    }
    const taskCommentsMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/comments$/);
    if (taskCommentsMatch) {
      if (req.method === 'GET') return listComments(context, idFromPath(taskCommentsMatch));
      if (req.method === 'POST') return createComment(context, idFromPath(taskCommentsMatch));
    }
    const taskStatusMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/(?:status|complete|block)$/);
    if (taskStatusMatch && req.method === 'POST') return changeTaskStatus(context, idFromPath(taskStatusMatch));
    const taskMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (taskMatch) {
      if (req.method === 'GET') return taskDetail(context, idFromPath(taskMatch));
      if (['PATCH', 'PUT'].includes(req.method)) return updateTask(context, idFromPath(taskMatch));
      if (req.method === 'DELETE') return archiveTask(context, idFromPath(taskMatch));
    }

    if (['/api/users', '/api/employees'].includes(url.pathname) && req.method === 'GET') return listUsers(context);
    if (url.pathname === '/api/users/invite' && req.method === 'POST') return inviteUser(context);
    const userMatch = url.pathname.match(/^\/api\/(?:users|employees)\/([^/]+)$/);
    if (userMatch) {
      if (req.method === 'GET') return userDetail(context, idFromPath(userMatch));
      if (req.method === 'PATCH') return updateUser(context, idFromPath(userMatch));
    }
    if (url.pathname === '/api/me' && req.method === 'PATCH') return updateUser(context, user.id);
    if (url.pathname === '/api/me/preferences' && req.method === 'PATCH') return updatePreferences(context);
    if (url.pathname === '/api/presence' && ['POST', 'PATCH'].includes(req.method)) return updatePresence(context);

    if (url.pathname === '/api/departments') {
      if (req.method === 'GET') return listDepartments(context);
      if (req.method === 'POST') return createDepartment(context);
    }
    const departmentMatch = url.pathname.match(/^\/api\/departments\/([^/]+)$/);
    if (departmentMatch) {
      if (req.method === 'GET') return departmentDetail(context, idFromPath(departmentMatch));
      if (req.method === 'PATCH') return updateDepartment(context, idFromPath(departmentMatch));
      if (req.method === 'DELETE') return deleteDepartment(context, idFromPath(departmentMatch));
    }

    if (url.pathname === '/api/projects') {
      if (req.method === 'GET') return listProjects(context);
      if (req.method === 'POST') return createProject(context);
    }
    const projectMatch = url.pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectMatch) {
      if (req.method === 'GET') return projectDetail(context, idFromPath(projectMatch));
      if (req.method === 'PATCH') return updateProject(context, idFromPath(projectMatch));
      if (req.method === 'DELETE') return archiveProject(context, idFromPath(projectMatch));
    }

    if (url.pathname === '/api/leads') {
      if (req.method === 'GET') return listLeads(context);
    }
    const leadMatch = url.pathname.match(/^\/api\/leads\/([^/]+)$/);
    if (leadMatch) {
      if (['PATCH', 'PUT'].includes(req.method)) return updateLead(context, idFromPath(leadMatch));
    }

    if (url.pathname === '/api/content-calendar' && req.method === 'GET') return listContentCalendar(context);

    if (['/api/calendar', '/api/calendar/events'].includes(url.pathname)) {
      if (req.method === 'GET') return listCalendar(context);
      if (req.method === 'POST') return createCalendarEvent(context);
    }
    const calendarMatch = url.pathname.match(/^\/api\/(?:calendar\/events|calendar-events)\/([^/]+)$/);
    if (calendarMatch) {
      if (req.method === 'GET') return calendarDetail(context, idFromPath(calendarMatch));
      if (req.method === 'PATCH') return updateCalendarEvent(context, idFromPath(calendarMatch));
      if (req.method === 'DELETE') return deleteCalendarEvent(context, idFromPath(calendarMatch));
    }

    if (url.pathname === '/api/notifications' && req.method === 'GET') return listNotificationRecords(context);
    if (['/api/notifications/read', '/api/notifications/read-all'].includes(url.pathname) && req.method === 'PATCH') return readNotifications(context);
    const notificationMatch = url.pathname.match(/^\/api\/notifications\/([^/]+)(?:\/read)?$/);
    if (notificationMatch && ['PATCH', 'POST'].includes(req.method)) return readNotification(context, idFromPath(notificationMatch));

    if (url.pathname === '/api/daily-updates') {
      if (req.method === 'GET') return listDailyUpdates(context);
      if (['POST', 'PUT'].includes(req.method)) return upsertDailyUpdate(context);
    }
    const updateMatch = url.pathname.match(/^\/api\/daily-updates\/(\d{4}-\d{2}-\d{2})$/);
    if (updateMatch) {
      if (req.method === 'GET') return dailyUpdateDetail(context, updateMatch[1]);
      if (['PUT', 'PATCH'].includes(req.method)) return upsertDailyUpdate(context, updateMatch[1]);
    }

    if (url.pathname === '/api/operations') {
      if (req.method === 'GET') return operationsCommandCenter(context);
    }
    const operationsMatch = url.pathname.match(/^\/api\/operations\/(attendance|clients|meetings|knowledge|kpis)$/);
    if (operationsMatch && req.method === 'POST') return createOperationsRecord(context, operationsMatch[1]);

    if (url.pathname === '/api/reports') {
      if (req.method === 'GET') return listReports(context);
    }
    if (url.pathname === '/api/reports/generate' && req.method === 'POST') return createReport(context);
    if (url.pathname === '/api/reports/export' && req.method === 'POST') return exportReportFromBody(context);
    const reportExportMatch = url.pathname.match(/^\/api\/reports\/([^/]+)\/export$/);
    if (reportExportMatch && req.method === 'GET') return exportReport(context, idFromPath(reportExportMatch));
    const reportMatch = url.pathname.match(/^\/api\/reports\/([^/]+)$/);
    if (reportMatch && req.method === 'GET') return reportDetail(context, idFromPath(reportMatch));

    if (url.pathname === '/api/backups') {
      if (req.method === 'GET') return listBackups(context);
      if (req.method === 'POST') return createBackup(context);
    }
    if (url.pathname === '/api/backups/export' && req.method === 'GET') return exportMonthlyBackup(context);
    const backupMatch = url.pathname.match(/^\/api\/backups\/([^/]+)\/download$/);
    if (backupMatch && req.method === 'GET') return downloadBackup(context, idFromPath(backupMatch));

    if (url.pathname === '/api/audit' && req.method === 'GET') return listAudit(context);
    if (url.pathname === '/api/settings' && req.method === 'GET') {
      sendJson(res, 200, { settings: getOrganizationSettings(db) });
      return true;
    }
    if (url.pathname === '/api/settings' && req.method === 'PATCH') return updateSettings(context);

    throw new HttpError(404, 'API_NOT_FOUND', 'API endpoint not found.');
  };
}

function operationsCommandCenter({ db, res }) {
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const clients = db.prepare(`SELECT c.id,c.name,c.status,c.health,c.monthly_revenue AS monthlyRevenue,
    c.next_milestone AS nextMilestone,c.next_milestone_date AS nextMilestoneDate,c.notes,
    c.owner_id AS ownerId,u.name AS ownerName FROM clients c LEFT JOIN users u ON u.id=c.owner_id
    ORDER BY CASE c.status WHEN 'At Risk' THEN 0 WHEN 'Onboarding' THEN 1 ELSE 2 END,c.name`).all();
  const attendance = db.prepare(`SELECT a.id,a.attendance_date AS attendanceDate,a.status,a.reason,a.approved,
    a.minutes_late AS minutesLate,a.user_id AS userId,u.name AS userName,e.title AS eventTitle
    FROM attendance a JOIN users u ON u.id=a.user_id LEFT JOIN calendar_events e ON e.id=a.event_id
    WHERE a.attendance_date>=date(?,'start of month') ORDER BY a.attendance_date DESC,u.name`).all(today);
  const meetings = db.prepare(`SELECT m.id,m.title,m.meeting_date AS meetingDate,m.source,m.recording_url AS recordingUrl,
    m.summary,m.decisions,m.action_items AS actionItems,m.risks,u.name AS createdByName
    FROM meeting_notes m JOIN users u ON u.id=m.created_by ORDER BY m.meeting_date DESC,m.created_at DESC LIMIT 30`).all();
  const knowledge = db.prepare(`SELECT k.id,k.item_type AS itemType,k.title,k.status,k.content,k.review_date AS reviewDate,k.tags,
    d.name AS departmentName,u.name AS ownerName FROM knowledge_items k
    LEFT JOIN departments d ON d.id=k.department_id LEFT JOIN users u ON u.id=k.owner_id
    WHERE k.status!='Archived' ORDER BY CASE k.status WHEN 'Needs Review' THEN 0 ELSE 1 END,k.title`).all();
  const kpis = db.prepare(`SELECT k.id,k.metric,k.category,k.period,k.target,k.actual,k.unit,k.notes,u.name AS ownerName
    FROM kpi_entries k LEFT JOIN users u ON u.id=k.owner_id WHERE k.period=? ORDER BY k.category,k.metric`).all(month);
  const totalAttendance = attendance.length;
  const attended = attendance.filter((x)=>['Present','Late'].includes(x.status)).length;
  const metrics = {
    monthlyRevenue: clients.filter((x)=>['Active','At Risk','Onboarding'].includes(x.status)).reduce((sum,x)=>sum+Number(x.monthlyRevenue||0),0),
    activeClients: clients.filter((x)=>x.status==='Active'||x.status==='At Risk').length,
    atRiskClients: clients.filter((x)=>x.status==='At Risk'||x.health<70).length,
    attendanceRate: totalAttendance ? Math.round(attended/totalAttendance*100) : 100,
    knowledgeCount: knowledge.length,
    meetingsDocumented: meetings.filter((x)=>x.meetingDate.startsWith(month)).length,
  };
  sendJson(res,200,{operations:{metrics,clients,attendance,meetings,knowledge,kpis}});
  return true;
}

async function createOperationsRecord({ db, req, res, user, events }, resource) {
  if (!isManager(user) && !isPeopleAdmin(user) && !isExecutive(user)) throw new HttpError(403,'FORBIDDEN','A manager or HR owner must record operations data.');
  const body = await readJson(req, 1_000_000);
  const now = nowIso();
  let id;
  if (resource === 'attendance') {
    id=newId('att');
    const userId=requiredString(body.userId,'userId',{max:100}); requireRecord(getUser(db,userId),'Employee');
    const date=optionalDate(body.attendanceDate,'attendanceDate')||now.slice(0,10);
    const status=enumValue(body.status,'status',['Present','Late','Absent','Excused']);
    db.prepare(`INSERT INTO attendance (id,user_id,event_id,attendance_date,status,reason,approved,minutes_late,recorded_by,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,event_id,attendance_date) DO UPDATE SET status=excluded.status,reason=excluded.reason,approved=excluded.approved,minutes_late=excluded.minutes_late,recorded_by=excluded.recorded_by`)
      .run(id,userId,body.eventId||null,date,status,optionalString(body.reason,'reason',{max:500}),bool(body.approved)?1:0,Math.max(0,Number(body.minutesLate)||0),user.id,now);
  } else if (resource === 'clients') {
    id=newId('cli');
    db.prepare(`INSERT INTO clients (id,name,owner_id,status,health,monthly_revenue,next_milestone,next_milestone_date,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,requiredString(body.name,'name',{max:160}),body.ownerId||null,enumValue(body.status||'Onboarding','status',['Lead','Onboarding','Active','At Risk','Paused','Churned']),Math.max(0,Math.min(100,Number(body.health)||80)),Math.max(0,Number(body.monthlyRevenue)||0),optionalString(body.nextMilestone,'nextMilestone',{max:300}),optionalDate(body.nextMilestoneDate,'nextMilestoneDate'),optionalString(body.notes,'notes',{max:3000}),now,now);
  } else if (resource === 'meetings') {
    id=newId('mtn');
    db.prepare(`INSERT INTO meeting_notes (id,event_id,title,meeting_date,source,recording_url,transcript,summary,decisions,action_items,risks,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,body.eventId||null,requiredString(body.title,'title',{max:200}),optionalDate(body.meetingDate,'meetingDate')||now.slice(0,10),optionalString(body.source,'source',{max:50})||'Fathom',optionalHttpUrl(body.recordingUrl,'recordingUrl'),optionalString(body.transcript,'transcript',{max:200000}),optionalString(body.summary,'summary',{max:10000}),optionalString(body.decisions,'decisions',{max:10000}),optionalString(body.actionItems,'actionItems',{max:10000}),optionalString(body.risks,'risks',{max:10000}),user.id,now,now);
  } else if (resource === 'knowledge') {
    id=newId('kb');
    db.prepare(`INSERT INTO knowledge_items (id,item_type,title,department_id,owner_id,status,content,review_date,tags,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,enumValue(body.itemType,'itemType',['SOP','Policy','Decision','Template','Process']),requiredString(body.title,'title',{max:200}),body.departmentId||null,body.ownerId||user.id,enumValue(body.status||'Draft','status',['Draft','Active','Needs Review','Archived']),optionalString(body.content,'content',{max:100000}),optionalDate(body.reviewDate,'reviewDate'),optionalString(body.tags,'tags',{max:500}),now,now);
  } else {
    id=newId('kpi'); const period=String(body.period||now.slice(0,7));
    db.prepare(`INSERT INTO kpi_entries (id,metric,category,owner_id,period,target,actual,unit,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(metric,owner_id,period) DO UPDATE SET target=excluded.target,actual=excluded.actual,unit=excluded.unit,notes=excluded.notes,updated_at=excluded.updated_at`)
      .run(id,requiredString(body.metric,'metric',{max:160}),requiredString(body.category,'category',{max:100}),body.ownerId||user.id,period,Number(body.target)||0,Number(body.actual)||0,optionalString(body.unit,'unit',{max:30})||'number',optionalString(body.notes,'notes',{max:1000}),now,now);
  }
  addAudit(db,{actorId:user.id,action:`operations.${resource}.create`,entityType:resource,entityId:id,after:body});
  events.publish('operations.updated',{resource,id});
  sendJson(res,201,{ok:true,id}); return true;
}

function permissionsFor(user) {
  return {
    canAssignTasks: hasPermission(user, 'task:assign'),
    canManageUsers: hasPermission(user, 'user:manage'),
    canManageDepartments: hasPermission(user, 'department:manage'),
    canManageProjects: hasPermission(user, 'project:manage'),
    canGenerateReports: hasPermission(user, 'report:generate'),
    canReadAudit: hasPermission(user, 'audit:read'),
    canManageBackups: hasPermission(user, 'backup:manage'),
  };
}

function bootstrap({ db, res, user }) {
  const today = new Date().toISOString().slice(0, 10);
  const tasks = db.prepare(`${TASK_SELECT}
    WHERE t.status NOT IN ('Cancelled', 'Archived')
    ORDER BY CASE t.priority WHEN 'Urgent' THEN 0 WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END,
      CASE WHEN t.deadline IS NULL THEN 1 ELSE 0 END, t.deadline LIMIT 200`).all();
  const users = db.prepare('SELECT id FROM users WHERE active = 1 ORDER BY name').all().map((row) => getUser(db, row.id));
  const departments = db.prepare(`SELECT d.id, d.name, d.slug, d.description, d.color,
    COUNT(DISTINCT u.id) AS employeeCount, COUNT(DISTINCT t.id) AS taskCount,
    COUNT(DISTINCT CASE WHEN t.status = 'Blocked' THEN t.id END) AS blockedCount
    FROM departments d LEFT JOIN users u ON u.department_id = d.id AND u.active = 1
    LEFT JOIN tasks t ON t.department_id = d.id AND t.status NOT IN ('Cancelled', 'Archived')
    GROUP BY d.id ORDER BY d.name`).all();
  const projects = selectProjects(db);
  const reports = db.prepare(`SELECT r.*, u.name AS generated_by_name FROM reports r
    JOIN users u ON u.id = r.generated_by ORDER BY r.created_at DESC LIMIT 20`).all().map(hydrateReport);
  const { events: calendarEvents, deadlines } = selectCalendar(db, {
    start: `${today.slice(0, 7)}-01`, end: `${today.slice(0, 7)}-31`, userId: null,
  });
  sendJson(res, 200, {
    user: getUser(db, user.id),
    preferences: getPreferences(db, user.id),
    permissions: permissionsFor(user),
    dashboard: getDashboard(db),
    tasks,
    users,
    employees: users,
    departments,
    projects,
    reports,
    activity: getActivity(db, { limit: 30 }),
    calendar: calendarEvents,
    events: calendarEvents,
    deadlines,
    notifications: getNotifications(db, user.id, { limit: 20 }),
    dailyUpdate: db.prepare(`SELECT id, user_id AS userId, update_date AS updateDate, yesterday, today, tomorrow,
      blockers, created_at AS createdAt, updated_at AS updatedAt FROM daily_updates WHERE user_id = ? AND update_date = ?`).get(user.id, today) || null,
    settings: getOrganizationSettings(db),
    swarm: getSwarmData(),
  });
  return true;
}

function listTasks({ db, res, url, user }) {
  const conditions = [];
  const params = [];
  const status = url.searchParams.get('status');
  if (status) {
    const statuses = status.split(',').map((item) => item.trim()).filter(Boolean);
    if (!statuses.length || statuses.some((item) => !TASK_STATUSES.includes(item))) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid task status filter.');
    }
    conditions.push(`t.status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
  } else {
    conditions.push("t.status != 'Archived'");
  }
  const directFilters = [
    ['ownerId', 't.owner_id'], ['departmentId', 't.department_id'], ['projectId', 't.project_id'], ['priority', 't.priority'],
  ];
  for (const [queryKey, column] of directFilters) {
    const value = url.searchParams.get(queryKey);
    if (value) { conditions.push(`${column} = ?`); params.push(value); }
  }
  if (bool(url.searchParams.get('mine'))) { conditions.push('t.owner_id = ?'); params.push(user.id); }
  if (bool(url.searchParams.get('overdue'))) {
    conditions.push("t.deadline < date('now') AND t.status NOT IN ('Completed', 'Cancelled', 'Archived')");
  }
  const planned = url.searchParams.get('planned') || url.searchParams.get('date');
  if (planned) {
    if (planned === 'today') conditions.push("t.planned_date = date('now')");
    else if (planned === 'tomorrow') conditions.push("t.planned_date = date('now', '+1 day')");
    else { conditions.push('t.planned_date = ?'); params.push(optionalDate(planned, 'planned')); }
  }
  const query = url.searchParams.get('q')?.trim();
  if (query) {
    conditions.push('(t.title LIKE ? OR t.description LIKE ? OR owner.name LIKE ?)');
    const like = `%${query.slice(0, 100)}%`;
    params.push(like, like, like);
  }
  const limit = boundedLimit(url, 50, 200);
  const offset = boundedOffset(url);
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const sort = url.searchParams.get('sort') === 'updated'
    ? 't.updated_at DESC'
    : `CASE t.priority WHEN 'Urgent' THEN 0 WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END,
       CASE WHEN t.deadline IS NULL THEN 1 ELSE 0 END, t.deadline, t.updated_at DESC`;
  const tasks = db.prepare(`${TASK_SELECT} ${where} ORDER BY ${sort} LIMIT ? OFFSET ?`).all(...params, limit, offset)
    .map((row) => ({ ...row, estimateMinutes: Number(row.estimateMinutes), commentCount: Number(row.commentCount) }));
  const count = db.prepare(`SELECT COUNT(*) AS count FROM tasks t JOIN users owner ON owner.id = t.owner_id ${where}`)
    .get(...params).count;
  sendJson(res, 200, { tasks, total: Number(count), limit, offset });
  return true;
}

async function createTask({ db, config, req, res, user, events }) {
  const body = await readJson(req, config.bodyLimitBytes);
  const ownerId = body.ownerId || user.id;
  if (ownerId !== user.id) requirePermission(user, 'task:assign');
  const owner = requireRecord(getUser(db, ownerId), 'Owner');
  const departmentId = body.departmentId === undefined ? owner.departmentId : body.departmentId;
  if (departmentId && !exists(db, 'departments', departmentId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Department not found.');
  const projectId = body.projectId || null;
  if (projectId && !exists(db, 'projects', projectId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Project not found.');
  const status = enumValue(body.status, 'status', TASK_STATUSES, 'Todo');
  const blockedReason = optionalString(body.blockedReason ?? body.reason, 'blockedReason', { max: 1000 });
  if (status === 'Blocked' && !blockedReason) throw new HttpError(400, 'VALIDATION_ERROR', 'blockedReason is required when blocking a task.');
  const timestamp = nowIso();
  const id = newId('tsk');
  const values = {
    id,
    title: requiredString(body.title, 'title', { max: 180 }),
    description: optionalString(body.description, 'description', { max: 10_000 }),
    priority: enumValue(body.priority, 'priority', TASK_PRIORITIES, 'Medium'),
    ownerId,
    departmentId: departmentId || null,
    projectId,
    status,
    deadline: optionalDate(body.deadline, 'deadline'),
    plannedDate: optionalDate(body.plannedDate, 'plannedDate'),
    estimateMinutes: integerValue(body.estimateMinutes, 'estimateMinutes', { min: 0, max: 100_000, fallback: 0 }),
    createdBy: user.id,
    completedAt: status === 'Completed' ? timestamp : null,
    blockedReason: status === 'Blocked' ? blockedReason : '',
  };
  let activity;
  transaction(db, () => {
    db.prepare(`INSERT INTO tasks
      (id, title, description, priority, owner_id, department_id, project_id, status, deadline, planned_date,
       estimate_minutes, created_by, completed_at, blocked_reason, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(values.id, values.title, values.description, values.priority, values.ownerId, values.departmentId,
        values.projectId, values.status, values.deadline, values.plannedDate, values.estimateMinutes,
        values.createdBy, values.completedAt, values.blockedReason, timestamp, timestamp);
    activity = addActivity(db, {
      type: 'task.created', actorId: user.id, subjectType: 'task', subjectId: id,
      message: `${user.name} created “${values.title}”`, metadata: { ownerId },
    });
    addAudit(db, { actorId: user.id, action: 'task.create', entityType: 'task', entityId: id, after: values, ipAddress: ip(req) });
    if (ownerId !== user.id) addNotification(db, {
      userId: ownerId, type: 'Task Assigned', title: 'New task assigned', body: values.title, targetType: 'task', targetId: id,
    });
  });
  const task = getTask(db, id);
  events.publish('task.created', { task, activity });
  sendJson(res, 201, { task });
  return true;
}

async function updateTask(context, id, suppliedBody = null) {
  const { db, config, req, res, user, events } = context;
  const before = requireRecord(getTask(db, id), 'Task');
  if (!canManageTask(user, before)) throw new HttpError(403, 'FORBIDDEN', 'You cannot edit this task.');
  const body = suppliedBody || await readJson(req, config.bodyLimitBytes);
  const ownerId = body.ownerId === undefined ? before.ownerId : body.ownerId;
  if (ownerId !== before.ownerId) requirePermission(user, 'task:assign');
  const owner = requireRecord(getUser(db, ownerId), 'Owner');
  const departmentId = body.departmentId === undefined ? before.departmentId : (body.departmentId || null);
  if (departmentId && !exists(db, 'departments', departmentId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Department not found.');
  const projectId = body.projectId === undefined ? before.projectId : (body.projectId || null);
  if (projectId && !exists(db, 'projects', projectId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Project not found.');
  const status = body.status === undefined ? before.status : enumValue(body.status, 'status', TASK_STATUSES);
  let blockedReason = body.blockedReason === undefined && body.reason === undefined
    ? before.blockedReason
    : optionalString(body.blockedReason ?? body.reason, 'blockedReason', { max: 1000 });
  if (status === 'Blocked' && !blockedReason) throw new HttpError(400, 'VALIDATION_ERROR', 'blockedReason is required when blocking a task.');
  if (status !== 'Blocked') blockedReason = '';
  const timestamp = nowIso();
  const next = {
    title: body.title === undefined ? before.title : requiredString(body.title, 'title', { max: 180 }),
    description: body.description === undefined ? before.description : optionalString(body.description, 'description', { max: 10_000 }),
    priority: body.priority === undefined ? before.priority : enumValue(body.priority, 'priority', TASK_PRIORITIES),
    ownerId,
    departmentId: body.departmentId === undefined && ownerId !== before.ownerId ? owner.departmentId : departmentId,
    projectId,
    status,
    deadline: body.deadline === undefined ? before.deadline : optionalDate(body.deadline, 'deadline'),
    plannedDate: body.plannedDate === undefined ? before.plannedDate : optionalDate(body.plannedDate, 'plannedDate'),
    estimateMinutes: body.estimateMinutes === undefined ? before.estimateMinutes : integerValue(body.estimateMinutes, 'estimateMinutes', { min: 0, max: 100_000 }),
    completedAt: status === 'Completed' ? (before.completedAt || timestamp) : null,
    blockedReason,
    archivedAt: status === 'Archived' ? (before.archivedAt || timestamp) : null,
  };
  let activity;
  transaction(db, () => {
    db.prepare(`UPDATE tasks SET title = ?, description = ?, priority = ?, owner_id = ?, department_id = ?,
      project_id = ?, status = ?, deadline = ?, planned_date = ?, estimate_minutes = ?, completed_at = ?,
      blocked_reason = ?, archived_at = ?, updated_at = ? WHERE id = ?`)
      .run(next.title, next.description, next.priority, next.ownerId, next.departmentId, next.projectId,
        next.status, next.deadline, next.plannedDate, next.estimateMinutes, next.completedAt,
        next.blockedReason, next.archivedAt, timestamp, id);
    const activityType = status !== before.status
      ? (status === 'Completed' ? 'task.completed' : status === 'Blocked' ? 'task.blocked' : 'task.status_changed')
      : 'task.updated';
    const message = status !== before.status
      ? `${user.name} moved “${next.title}” to ${status}`
      : `${user.name} updated “${next.title}”`;
    activity = addActivity(db, { type: activityType, actorId: user.id, subjectType: 'task', subjectId: id, message, metadata: { fromStatus: before.status, toStatus: status } });
    addAudit(db, { actorId: user.id, action: 'task.update', entityType: 'task', entityId: id, before, after: next, ipAddress: ip(req) });
    if (next.ownerId !== before.ownerId) addNotification(db, {
      userId: next.ownerId, type: 'Task Assigned', title: 'Task assigned to you', body: next.title, targetType: 'task', targetId: id,
    });
    if (status === 'Completed' && before.status !== 'Completed' && before.createdBy !== user.id) addNotification(db, {
      userId: before.createdBy, type: 'Task Completed', title: 'Task completed', body: next.title, targetType: 'task', targetId: id,
    });
  });
  const task = getTask(db, id);
  events.publish('task.updated', { task, activity });
  sendJson(res, 200, { task });
  return true;
}

async function changeTaskStatus(context, id) {
  const body = await readJson(context.req, context.config.bodyLimitBytes);
  if (!body.status) {
    if (context.url.pathname.endsWith('/complete')) body.status = 'Completed';
    else if (context.url.pathname.endsWith('/block')) body.status = 'Blocked';
  }
  return updateTask(context, id, body);
}

function archiveTask(context, id) {
  return updateTask(context, id, { status: 'Archived' });
}

function taskDetail({ db, res }, id) {
  const task = requireRecord(getTask(db, id), 'Task');
  const comments = db.prepare(`
    SELECT c.id, c.task_id AS taskId, c.author_id AS authorId, u.name AS authorName,
      u.avatar_url AS authorAvatar, c.body, c.created_at AS createdAt, c.updated_at AS updatedAt
    FROM task_comments c JOIN users u ON u.id = c.author_id WHERE c.task_id = ? ORDER BY c.created_at
  `).all(id);
  const history = db.prepare(`
    SELECT id, type, actor_id AS actorId, message, metadata_json AS metadataJson, created_at AS createdAt
    FROM activity_events WHERE subject_type = 'task' AND subject_id = ? ORDER BY created_at DESC
  `).all(id).map(({ metadataJson, ...row }) => {
    try { return { ...row, metadata: JSON.parse(metadataJson) }; } catch { return { ...row, metadata: {} }; }
  });
  sendJson(res, 200, { task, comments, history });
  return true;
}

function listComments({ db, res }, taskId) {
  requireRecord(getTask(db, taskId), 'Task');
  const comments = db.prepare(`
    SELECT c.id, c.task_id AS taskId, c.author_id AS authorId, u.name AS authorName,
      u.avatar_url AS authorAvatar, c.body, c.created_at AS createdAt, c.updated_at AS updatedAt
    FROM task_comments c JOIN users u ON u.id = c.author_id WHERE c.task_id = ? ORDER BY c.created_at
  `).all(taskId);
  sendJson(res, 200, { comments });
  return true;
}

async function createComment({ db, config, req, res, user, events }, taskId) {
  const task = requireRecord(getTask(db, taskId), 'Task');
  const body = await readJson(req, config.bodyLimitBytes);
  const text = requiredString(body.body ?? body.comment, 'body', { max: 5000 });
  const id = newId('cmt');
  const timestamp = nowIso();
  let activity;
  transaction(db, () => {
    db.prepare(`INSERT INTO task_comments (id, task_id, author_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, taskId, user.id, text, timestamp, timestamp);
    activity = addActivity(db, { type: 'task.commented', actorId: user.id, subjectType: 'task', subjectId: taskId, message: `${user.name} commented on “${task.title}”` });
    addAudit(db, { actorId: user.id, action: 'comment.create', entityType: 'task_comment', entityId: id, after: { taskId, body: text }, ipAddress: ip(req) });
    if (task.ownerId !== user.id) addNotification(db, { userId: task.ownerId, type: 'Task Comment', title: 'New task comment', body: `${user.name}: ${text.slice(0, 120)}`, targetType: 'task', targetId: taskId });
  });
  const comment = db.prepare(`SELECT c.id, c.task_id AS taskId, c.author_id AS authorId, u.name AS authorName,
    u.avatar_url AS authorAvatar, c.body, c.created_at AS createdAt, c.updated_at AS updatedAt
    FROM task_comments c JOIN users u ON u.id = c.author_id WHERE c.id = ?`).get(id);
  events.publish('task.commented', { taskId, comment, activity });
  sendJson(res, 201, { comment });
  return true;
}

function search({ db, res, url }) {
  const q = requiredString(url.searchParams.get('q') || '', 'q', { min: 2, max: 100 });
  const like = `%${q}%`;
  const limit = boundedLimit(url, 8, 25);
  const employees = db.prepare(`SELECT u.id, u.name, u.title, u.role, u.avatar_url AS avatarUrl,
    d.name AS departmentName FROM users u LEFT JOIN departments d ON d.id = u.department_id
    WHERE u.active = 1 AND (u.name LIKE ? OR u.email LIKE ? OR u.title LIKE ?) ORDER BY u.name LIMIT ?`).all(like, like, like, limit);
  const tasks = db.prepare(`SELECT t.id, t.title, t.status, t.priority, u.name AS ownerName
    FROM tasks t JOIN users u ON u.id = t.owner_id WHERE t.status != 'Archived'
    AND (t.title LIKE ? OR t.description LIKE ?) ORDER BY t.updated_at DESC LIMIT ?`).all(like, like, limit);
  const departments = db.prepare('SELECT id, name, description, color FROM departments WHERE name LIKE ? OR description LIKE ? ORDER BY name LIMIT ?').all(like, like, limit);
  const projects = db.prepare(`SELECT id, name, project_key AS projectKey, status, health, progress
    FROM projects WHERE status != 'Archived' AND (name LIKE ? OR description LIKE ? OR project_key LIKE ?) ORDER BY updated_at DESC LIMIT ?`).all(like, like, like, limit);
  const comments = db.prepare(`SELECT c.id, c.task_id AS taskId, c.body, u.name AS authorName,
    t.title AS taskTitle, c.created_at AS createdAt FROM task_comments c JOIN users u ON u.id = c.author_id
    JOIN tasks t ON t.id = c.task_id WHERE c.body LIKE ? ORDER BY c.created_at DESC LIMIT ?`).all(like, limit);
  sendJson(res, 200, { query: q, results: { employees, users: employees, tasks, departments, projects, comments }, total: employees.length + tasks.length + departments.length + projects.length + comments.length });
  return true;
}

function listUsers({ db, res, url }) {
  const conditions = ['u.active = 1'];
  const params = [];
  for (const [key, column] of [['departmentId', 'u.department_id'], ['role', 'u.role'], ['availability', 'u.availability']]) {
    const value = url.searchParams.get(key);
    if (value) { conditions.push(`${column} = ?`); params.push(value); }
  }
  const query = url.searchParams.get('q')?.trim();
  if (query) { conditions.push('(u.name LIKE ? OR u.title LIKE ? OR u.email LIKE ?)'); params.push(`%${query}%`, `%${query}%`, `%${query}%`); }
  const ids = db.prepare(`SELECT u.id FROM users u WHERE ${conditions.join(' AND ')} ORDER BY u.name`).all(...params);
  const users = ids.map((row) => getUser(db, row.id));
  sendJson(res, 200, { users, employees: users, total: users.length });
  return true;
}

function userDetail({ db, res }, id) {
  const employee = requireRecord(getUser(db, id), 'Employee');
  const tasks = db.prepare(`${TASK_SELECT} WHERE t.owner_id = ? AND t.status != 'Archived' ORDER BY t.updated_at DESC LIMIT 50`).all(id);
  const dailyUpdates = db.prepare(`SELECT id, user_id AS userId, update_date AS updateDate, yesterday, today, tomorrow,
    blockers, created_at AS createdAt, updated_at AS updatedAt FROM daily_updates WHERE user_id = ? ORDER BY update_date DESC LIMIT 14`).all(id);
  sendJson(res, 200, { user: employee, employee, tasks, dailyUpdates });
  return true;
}

async function updateUser({ db, config, req, res, user, events }, id) {
  const before = requireRecord(getUser(db, id), 'Employee');
  const self = id === user.id;
  if (!self && !isPeopleAdmin(user)) throw new HttpError(403, 'FORBIDDEN', 'You cannot edit this profile.');
  const body = await readJson(req, config.bodyLimitBytes);
  if (!self) requirePermission(user, 'user:manage');
  const administrative = !self || isPeopleAdmin(user);
  const name = body.name === undefined ? before.name : requiredString(body.name, 'name', { max: 100 });
  const title = body.title === undefined ? before.title : requiredString(body.title, 'title', { max: 120 });
  let email = before.email;
  let role = before.role;
  let departmentId = before.departmentId;
  let active = before.active;
  if (administrative) {
    if (body.email !== undefined) {
      email = requiredString(body.email, 'email', { max: 254 }).toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'VALIDATION_ERROR', 'email is invalid.');
    }
    if (body.role !== undefined) role = enumValue(body.role, 'role', ROLES);
    if (body.departmentId !== undefined) {
      departmentId = body.departmentId || null;
      if (departmentId && !exists(db, 'departments', departmentId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Department not found.');
    }
    if (body.active !== undefined) active = bool(body.active);
  }
  const avatarUrl = body.avatarUrl === undefined ? before.avatarUrl : optionalString(body.avatarUrl, 'avatarUrl', { max: 2000 });
  const phone = body.phone === undefined ? before.phone : optionalString(body.phone, 'phone', { max: 40 });
  const timezone = body.timezone === undefined ? before.timezone : requiredString(body.timezone, 'timezone', { max: 80 });
  const timestamp = nowIso();
  try {
    db.prepare(`UPDATE users SET email = ?, name = ?, title = ?, role = ?, department_id = ?, avatar_url = ?,
      phone = ?, timezone = ?, active = ?, updated_at = ? WHERE id = ?`)
      .run(email, name, title, role, departmentId, avatarUrl, phone, timezone, active ? 1 : 0, timestamp, id);
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) throw new HttpError(409, 'EMAIL_EXISTS', 'That email is already in use.');
    throw error;
  }
  const after = getUser(db, id);
  addAudit(db, { actorId: user.id, action: 'user.update', entityType: 'user', entityId: id, before, after, ipAddress: ip(req) });
  events.publish('user.updated', { user: after });
  sendJson(res, 200, { user: after, employee: after });
  return true;
}

async function updatePreferences({ db, config, req, res, user }) {
  const body = await readJson(req, config.bodyLimitBytes);
  const before = getPreferences(db, user.id);
  const theme = body.theme === undefined ? before.theme : enumValue(body.theme, 'theme', ['dark', 'light', 'system']);
  const compactMode = body.compactMode === undefined ? before.compactMode : bool(body.compactMode);
  const emailNotifications = body.emailNotifications === undefined ? before.emailNotifications : bool(body.emailNotifications);
  const desktopNotifications = body.desktopNotifications === undefined ? before.desktopNotifications : bool(body.desktopNotifications);
  const dailyDigest = body.dailyDigest === undefined ? before.dailyDigest : bool(body.dailyDigest);
  db.prepare(`UPDATE user_preferences SET theme = ?, compact_mode = ?, email_notifications = ?,
    desktop_notifications = ?, daily_digest = ?, updated_at = ? WHERE user_id = ?`)
    .run(theme, compactMode ? 1 : 0, emailNotifications ? 1 : 0, desktopNotifications ? 1 : 0, dailyDigest ? 1 : 0, nowIso(), user.id);
  const preferences = getPreferences(db, user.id);
  addAudit(db, { actorId: user.id, action: 'preferences.update', entityType: 'user_preferences', entityId: user.id, before, after: preferences, ipAddress: ip(req) });
  sendJson(res, 200, { preferences });
  return true;
}

async function updatePresence({ db, config, req, res, user, events }) {
  const body = await readJson(req, config.bodyLimitBytes);
  const availability = enumValue(body.availability ?? body.status, 'availability', AVAILABILITIES);
  const statusMessage = body.statusMessage === undefined ? user.statusMessage : optionalString(body.statusMessage, 'statusMessage', { max: 180 });
  const timestamp = nowIso();
  db.prepare('UPDATE users SET availability = ?, status_message = ?, last_seen_at = ?, updated_at = ? WHERE id = ?')
    .run(availability, statusMessage, timestamp, timestamp, user.id);
  const updated = getUser(db, user.id);
  addActivity(db, { type: 'presence.updated', actorId: user.id, subjectType: 'user', subjectId: user.id, message: `${user.name} is ${availability}` });
  events.publish('presence.updated', { user: updated });
  sendJson(res, 200, { user: updated, presence: { availability, statusMessage, lastSeenAt: timestamp } });
  return true;
}

function listDepartments({ db, res }) {
  const departments = db.prepare(`
    SELECT d.id, d.name, d.slug, d.description, d.color, d.created_at AS createdAt, d.updated_at AS updatedAt,
      COUNT(DISTINCT u.id) AS employeeCount,
      COUNT(DISTINCT CASE WHEN t.status NOT IN ('Cancelled', 'Archived') THEN t.id END) AS taskCount,
      COUNT(DISTINCT CASE WHEN t.status = 'Completed' THEN t.id END) AS completedCount,
      COUNT(DISTINCT CASE WHEN t.status = 'Blocked' THEN t.id END) AS blockedCount
    FROM departments d LEFT JOIN users u ON u.department_id = d.id AND u.active = 1
    LEFT JOIN tasks t ON t.department_id = d.id GROUP BY d.id ORDER BY d.name
  `).all().map((row) => ({ ...row, employeeCount: Number(row.employeeCount), taskCount: Number(row.taskCount), completedCount: Number(row.completedCount), blockedCount: Number(row.blockedCount) }));
  sendJson(res, 200, { departments });
  return true;
}

function departmentDetail({ db, res }, id) {
  const department = requireRecord(db.prepare(`SELECT id, name, slug, description, color,
    created_at AS createdAt, updated_at AS updatedAt FROM departments WHERE id = ?`).get(id), 'Department');
  const employees = db.prepare('SELECT id FROM users WHERE department_id = ? AND active = 1 ORDER BY name').all(id).map((row) => getUser(db, row.id));
  const tasks = db.prepare(`${TASK_SELECT} WHERE t.department_id = ? AND t.status != 'Archived' ORDER BY t.updated_at DESC LIMIT 100`).all(id);
  const projects = db.prepare(`SELECT id, name, project_key AS projectKey, status, health, progress, due_date AS dueDate FROM projects WHERE department_id = ? AND status != 'Archived' ORDER BY updated_at DESC`).all(id);
  sendJson(res, 200, { department, employees, tasks, projects });
  return true;
}

async function createDepartment({ db, config, req, res, user, events }) {
  requirePermission(user, 'department:manage');
  const body = await readJson(req, config.bodyLimitBytes);
  const name = requiredString(body.name, 'name', { max: 100 });
  const slug = optionalString(body.slug, 'slug', { max: 100, fallback: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') });
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new HttpError(400, 'VALIDATION_ERROR', 'slug must contain lowercase letters, numbers, and hyphens.');
  const description = optionalString(body.description, 'description', { max: 1000 });
  const color = optionalString(body.color, 'color', { max: 20, fallback: '#38bdf8' });
  const id = newId('dep');
  const timestamp = nowIso();
  try {
    db.prepare(`INSERT INTO departments (id, name, slug, description, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, name, slug, description, color, timestamp, timestamp);
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) throw new HttpError(409, 'DEPARTMENT_EXISTS', 'A department with that name or slug already exists.');
    throw error;
  }
  const department = db.prepare('SELECT id, name, slug, description, color, created_at AS createdAt, updated_at AS updatedAt FROM departments WHERE id = ?').get(id);
  addAudit(db, { actorId: user.id, action: 'department.create', entityType: 'department', entityId: id, after: department, ipAddress: ip(req) });
  const activity = addActivity(db, { type: 'department.created', actorId: user.id, subjectType: 'department', subjectId: id, message: `${user.name} created ${name}` });
  events.publish('department.created', { department, activity });
  sendJson(res, 201, { department });
  return true;
}

async function updateDepartment({ db, config, req, res, user, events }, id) {
  requirePermission(user, 'department:manage');
  const before = requireRecord(db.prepare('SELECT * FROM departments WHERE id = ?').get(id), 'Department');
  const body = await readJson(req, config.bodyLimitBytes);
  const name = body.name === undefined ? before.name : requiredString(body.name, 'name', { max: 100 });
  const slug = body.slug === undefined ? before.slug : requiredString(body.slug, 'slug', { max: 100 });
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new HttpError(400, 'VALIDATION_ERROR', 'slug is invalid.');
  const description = body.description === undefined ? before.description : optionalString(body.description, 'description', { max: 1000 });
  const color = body.color === undefined ? before.color : optionalString(body.color, 'color', { max: 20 });
  try {
    db.prepare('UPDATE departments SET name = ?, slug = ?, description = ?, color = ?, updated_at = ? WHERE id = ?')
      .run(name, slug, description, color, nowIso(), id);
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) throw new HttpError(409, 'DEPARTMENT_EXISTS', 'A department with that name or slug already exists.');
    throw error;
  }
  const department = db.prepare('SELECT id, name, slug, description, color, created_at AS createdAt, updated_at AS updatedAt FROM departments WHERE id = ?').get(id);
  addAudit(db, { actorId: user.id, action: 'department.update', entityType: 'department', entityId: id, before, after: department, ipAddress: ip(req) });
  events.publish('department.updated', { department });
  sendJson(res, 200, { department });
  return true;
}

function deleteDepartment({ db, req, res, user, events }, id) {
  requirePermission(user, 'department:manage');
  const department = requireRecord(db.prepare('SELECT * FROM departments WHERE id = ?').get(id), 'Department');
  const members = db.prepare('SELECT COUNT(*) AS count FROM users WHERE department_id = ? AND active = 1').get(id).count;
  if (members) throw new HttpError(409, 'DEPARTMENT_NOT_EMPTY', 'Move active employees before deleting this department.');
  db.prepare('DELETE FROM departments WHERE id = ?').run(id);
  addAudit(db, { actorId: user.id, action: 'department.delete', entityType: 'department', entityId: id, before: department, ipAddress: ip(req) });
  events.publish('department.deleted', { id });
  sendJson(res, 200, { ok: true, id });
  return true;
}

function selectProjects(db, { status = null, health = null, departmentId = null, q = null } = {}) {
  const conditions = [];
  const params = [];
  if (status) { conditions.push('p.status = ?'); params.push(status); }
  else conditions.push("p.status != 'Archived'");
  if (health) { conditions.push('p.health = ?'); params.push(health); }
  if (departmentId) { conditions.push('p.department_id = ?'); params.push(departmentId); }
  if (q) { conditions.push('(p.name LIKE ? OR p.description LIKE ? OR p.project_key LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  return db.prepare(`
    SELECT p.id, p.name, p.project_key AS projectKey, p.description, p.status, p.health,
      p.owner_id AS ownerId, owner.name AS ownerName, p.department_id AS departmentId,
      d.name AS departmentName, p.start_date AS startDate, p.due_date AS dueDate, p.progress,
      p.created_by AS createdBy, creator.name AS createdByName, p.created_at AS createdAt, p.updated_at AS updatedAt,
      COUNT(t.id) AS taskCount,
      COUNT(CASE WHEN t.status = 'Completed' THEN 1 END) AS completedTaskCount,
      COUNT(CASE WHEN t.status = 'Blocked' THEN 1 END) AS blockedTaskCount
    FROM projects p
    LEFT JOIN users owner ON owner.id = p.owner_id
    JOIN users creator ON creator.id = p.created_by
    LEFT JOIN departments d ON d.id = p.department_id
    LEFT JOIN tasks t ON t.project_id = p.id AND t.status NOT IN ('Cancelled', 'Archived')
    WHERE ${conditions.join(' AND ')} GROUP BY p.id
    ORDER BY CASE p.health WHEN 'Off Track' THEN 0 WHEN 'At Risk' THEN 1 ELSE 2 END,
      CASE WHEN p.due_date IS NULL THEN 1 ELSE 0 END, p.due_date, p.name
  `).all(...params).map((row) => ({
    ...row, progress: Number(row.progress), taskCount: Number(row.taskCount),
    completedTaskCount: Number(row.completedTaskCount), blockedTaskCount: Number(row.blockedTaskCount),
  }));
}

function listProjects({ db, res, url }) {
  const status = url.searchParams.get('status');
  const health = url.searchParams.get('health');
  if (status) enumValue(status, 'status', PROJECT_STATUSES);
  if (health) enumValue(health, 'health', PROJECT_HEALTH);
  const projects = selectProjects(db, { status, health, departmentId: url.searchParams.get('departmentId'), q: url.searchParams.get('q')?.slice(0, 100) });
  sendJson(res, 200, { projects, total: projects.length });
  return true;
}

function projectDetail({ db, res }, id) {
  const project = requireRecord(selectProjects(db, {}).find((item) => item.id === id), 'Project');
  const tasks = db.prepare(`${TASK_SELECT} WHERE t.project_id = ? AND t.status != 'Archived' ORDER BY t.updated_at DESC`).all(id);
  const events = db.prepare(`SELECT id, title, description, event_type AS eventType, starts_at AS startsAt,
    ends_at AS endsAt, all_day AS allDay, location, meeting_url AS meetingUrl, notes
    FROM calendar_events WHERE project_id = ? ORDER BY starts_at DESC`).all(id).map((row) => ({ ...row, allDay: Boolean(row.allDay) }));
  sendJson(res, 200, { project, tasks, events });
  return true;
}

async function createProject({ db, config, req, res, user, events }) {
  requirePermission(user, 'project:manage');
  const body = await readJson(req, config.bodyLimitBytes);
  const ownerId = body.ownerId || user.id;
  requireRecord(getUser(db, ownerId), 'Owner');
  const departmentId = body.departmentId || null;
  if (departmentId && !exists(db, 'departments', departmentId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Department not found.');
  const name = requiredString(body.name, 'name', { max: 160 });
  const projectKey = requiredString(body.projectKey ?? body.key, 'projectKey', { max: 12 }).toUpperCase();
  if (!/^[A-Z][A-Z0-9]{1,11}$/.test(projectKey)) throw new HttpError(400, 'VALIDATION_ERROR', 'projectKey must contain 2–12 uppercase letters or numbers.');
  const project = {
    id: newId('prj'), name, projectKey,
    description: optionalString(body.description, 'description', { max: 10_000 }),
    status: enumValue(body.status, 'status', PROJECT_STATUSES, 'Planned'),
    health: enumValue(body.health, 'health', PROJECT_HEALTH, 'On Track'),
    ownerId, departmentId,
    startDate: optionalDate(body.startDate, 'startDate'),
    dueDate: optionalDate(body.dueDate, 'dueDate'),
    progress: integerValue(body.progress, 'progress', { min: 0, max: 100, fallback: 0 }),
    createdBy: user.id, createdAt: nowIso(),
  };
  try {
    db.prepare(`INSERT INTO projects
      (id, name, project_key, description, status, health, owner_id, department_id, start_date, due_date,
       progress, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(project.id, project.name, project.projectKey, project.description, project.status, project.health,
        project.ownerId, project.departmentId, project.startDate, project.dueDate, project.progress,
        project.createdBy, project.createdAt, project.createdAt);
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) throw new HttpError(409, 'PROJECT_KEY_EXISTS', 'That project key is already in use.');
    throw error;
  }
  addAudit(db, { actorId: user.id, action: 'project.create', entityType: 'project', entityId: project.id, after: project, ipAddress: ip(req) });
  const activity = addActivity(db, { type: 'project.created', actorId: user.id, subjectType: 'project', subjectId: project.id, message: `${user.name} created ${project.name}` });
  const created = selectProjects(db, {}).find((item) => item.id === project.id);
  events.publish('project.created', { project: created, activity });
  sendJson(res, 201, { project: created });
  return true;
}

async function updateProject({ db, config, req, res, user, events }, id, suppliedBody = null) {
  requirePermission(user, 'project:manage');
  const before = requireRecord(db.prepare('SELECT * FROM projects WHERE id = ?').get(id), 'Project');
  if (!isExecutive(user) && before.department_id && user.departmentId && before.department_id !== user.departmentId) {
    throw new HttpError(403, 'FORBIDDEN', 'You cannot manage this project.');
  }
  const body = suppliedBody || await readJson(req, config.bodyLimitBytes);
  const ownerId = body.ownerId === undefined ? before.owner_id : body.ownerId;
  requireRecord(getUser(db, ownerId), 'Owner');
  const departmentId = body.departmentId === undefined ? before.department_id : (body.departmentId || null);
  if (departmentId && !exists(db, 'departments', departmentId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Department not found.');
  const projectKey = body.projectKey === undefined && body.key === undefined ? before.project_key : requiredString(body.projectKey ?? body.key, 'projectKey', { max: 12 }).toUpperCase();
  const next = {
    name: body.name === undefined ? before.name : requiredString(body.name, 'name', { max: 160 }),
    projectKey,
    description: body.description === undefined ? before.description : optionalString(body.description, 'description', { max: 10_000 }),
    status: body.status === undefined ? before.status : enumValue(body.status, 'status', PROJECT_STATUSES),
    health: body.health === undefined ? before.health : enumValue(body.health, 'health', PROJECT_HEALTH),
    ownerId, departmentId,
    startDate: body.startDate === undefined ? before.start_date : optionalDate(body.startDate, 'startDate'),
    dueDate: body.dueDate === undefined ? before.due_date : optionalDate(body.dueDate, 'dueDate'),
    progress: body.progress === undefined ? before.progress : integerValue(body.progress, 'progress', { min: 0, max: 100 }),
  };
  try {
    db.prepare(`UPDATE projects SET name = ?, project_key = ?, description = ?, status = ?, health = ?,
      owner_id = ?, department_id = ?, start_date = ?, due_date = ?, progress = ?, updated_at = ? WHERE id = ?`)
      .run(next.name, next.projectKey, next.description, next.status, next.health, next.ownerId,
        next.departmentId, next.startDate, next.dueDate, next.progress, nowIso(), id);
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) throw new HttpError(409, 'PROJECT_KEY_EXISTS', 'That project key is already in use.');
    throw error;
  }
  const project = selectProjects(db, { status: next.status }).find((item) => item.id === id)
    || selectProjects(db, { status: 'Archived' }).find((item) => item.id === id);
  addAudit(db, { actorId: user.id, action: 'project.update', entityType: 'project', entityId: id, before, after: next, ipAddress: ip(req) });
  const activity = addActivity(db, { type: 'project.updated', actorId: user.id, subjectType: 'project', subjectId: id, message: `${user.name} updated ${next.name}`, metadata: { health: next.health, progress: next.progress } });
  events.publish('project.updated', { project, activity });
  sendJson(res, 200, { project });
  return true;
}

function archiveProject(context, id) {
  return updateProject(context, id, { status: 'Archived' });
}

function eventById(db, id) {
  const event = db.prepare(`
    SELECT e.id, e.title, e.description, e.event_type AS eventType, e.starts_at AS startsAt,
      e.ends_at AS endsAt, e.all_day AS allDay, e.location, e.meeting_url AS meetingUrl,
      e.project_id AS projectId, p.name AS projectName, e.organizer_id AS organizerId,
      u.name AS organizerName, e.notes, e.created_at AS createdAt, e.updated_at AS updatedAt
    FROM calendar_events e JOIN users u ON u.id = e.organizer_id
    LEFT JOIN projects p ON p.id = e.project_id WHERE e.id = ?
  `).get(id);
  if (!event) return null;
  event.allDay = Boolean(event.allDay);
  event.attendees = db.prepare(`SELECT u.id, u.name, u.avatar_url AS avatarUrl, a.response
    FROM event_attendees a JOIN users u ON u.id = a.user_id WHERE a.event_id = ? ORDER BY u.name`).all(id);
  return event;
}

function selectCalendar(db, { start, end, userId = null }) {
  const conditions = ['date(e.starts_at) <= ?', 'date(e.ends_at) >= ?'];
  const params = [end, start];
  if (userId) {
    conditions.push('(e.organizer_id = ? OR EXISTS (SELECT 1 FROM event_attendees ea WHERE ea.event_id = e.id AND ea.user_id = ?))');
    params.push(userId, userId);
  }
  const ids = db.prepare(`SELECT e.id FROM calendar_events e WHERE ${conditions.join(' AND ')} ORDER BY e.starts_at`).all(...params);
  const events = ids.map((row) => eventById(db, row.id));
  const deadlines = db.prepare(`${TASK_SELECT} WHERE t.deadline BETWEEN ? AND ? AND t.status NOT IN ('Completed', 'Cancelled', 'Archived') ORDER BY t.deadline`).all(start, end);
  return { events, deadlines };
}

function calendarRange(url) {
  const month = url.searchParams.get('month');
  if (month) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, 'VALIDATION_ERROR', 'month must use YYYY-MM.');
    const first = `${month}-01`;
    const point = new Date(`${first}T12:00:00Z`);
    const last = new Date(Date.UTC(point.getUTCFullYear(), point.getUTCMonth() + 1, 0, 12)).toISOString().slice(0, 10);
    return { start: first, end: last };
  }
  const start = optionalDate(url.searchParams.get('start'), 'start') || new Date().toISOString().slice(0, 8) + '01';
  const defaultEnd = new Date(new Date(`${start}T12:00:00Z`).setUTCDate(new Date(`${start}T12:00:00Z`).getUTCDate() + 45)).toISOString().slice(0, 10);
  const end = optionalDate(url.searchParams.get('end'), 'end') || defaultEnd;
  return { start, end };
}

function listCalendar({ db, res, url, user }) {
  const range = calendarRange(url);
  const selected = selectCalendar(db, { ...range, userId: bool(url.searchParams.get('mine')) ? user.id : null });
  sendJson(res, 200, { ...selected, calendar: selected.events, range });
  return true;
}

function calendarDetail({ db, res }, id) {
  const event = requireRecord(eventById(db, id), 'Calendar event');
  sendJson(res, 200, { event });
  return true;
}

function validateAttendees(db, value, organizerId) {
  const ids = Array.isArray(value) ? [...new Set(value.filter((id) => typeof id === 'string'))] : [];
  if (!ids.includes(organizerId)) ids.push(organizerId);
  for (const id of ids) requireRecord(getUser(db, id), 'Attendee');
  return ids;
}

async function createCalendarEvent({ db, config, req, res, user, events }) {
  const body = await readJson(req, config.bodyLimitBytes);
  const startsAt = requiredDateTime(body.startsAt, 'startsAt');
  const endsAt = requiredDateTime(body.endsAt, 'endsAt');
  if (endsAt <= startsAt) throw new HttpError(400, 'VALIDATION_ERROR', 'endsAt must be after startsAt.');
  const projectId = body.projectId || null;
  if (projectId && !exists(db, 'projects', projectId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Project not found.');
  const record = {
    id: newId('evt'), title: requiredString(body.title, 'title', { max: 180 }),
    description: optionalString(body.description, 'description', { max: 5000 }),
    eventType: enumValue(body.eventType, 'eventType', EVENT_TYPES, 'Meeting'), startsAt, endsAt,
    allDay: bool(body.allDay), location: optionalString(body.location, 'location', { max: 300 }),
    meetingUrl: optionalHttpUrl(body.meetingUrl, 'meetingUrl'), projectId,
    organizerId: user.id, notes: optionalString(body.notes, 'notes', { max: 20_000 }), createdAt: nowIso(),
  };
  const attendeeIds = validateAttendees(db, body.attendeeIds, user.id);
  transaction(db, () => {
    db.prepare(`INSERT INTO calendar_events
      (id, title, description, event_type, starts_at, ends_at, all_day, location, meeting_url,
       project_id, organizer_id, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(record.id, record.title, record.description, record.eventType, record.startsAt, record.endsAt,
        record.allDay ? 1 : 0, record.location, record.meetingUrl, record.projectId, record.organizerId,
        record.notes, record.createdAt, record.createdAt);
    const addAttendee = db.prepare('INSERT INTO event_attendees (event_id, user_id, response) VALUES (?, ?, ?)');
    for (const attendeeId of attendeeIds) addAttendee.run(record.id, attendeeId, attendeeId === user.id ? 'Accepted' : 'Pending');
    addAudit(db, { actorId: user.id, action: 'calendar.create', entityType: 'calendar_event', entityId: record.id, after: record, ipAddress: ip(req) });
    addActivity(db, { type: 'calendar.created', actorId: user.id, subjectType: 'calendar_event', subjectId: record.id, message: `${user.name} scheduled “${record.title}”` });
    for (const attendeeId of attendeeIds.filter((id) => id !== user.id)) addNotification(db, {
      userId: attendeeId, type: 'Meeting Starting', title: 'Calendar invitation', body: record.title, targetType: 'calendar_event', targetId: record.id,
    });
  });
  const event = eventById(db, record.id);
  events.publish('calendar.created', { event });
  sendJson(res, 201, { event });
  return true;
}

async function updateCalendarEvent({ db, config, req, res, user, events }, id) {
  const before = requireRecord(eventById(db, id), 'Calendar event');
  if (before.organizerId !== user.id && !isManager(user)) throw new HttpError(403, 'FORBIDDEN', 'You cannot edit this event.');
  const body = await readJson(req, config.bodyLimitBytes);
  const startsAt = body.startsAt === undefined ? before.startsAt : requiredDateTime(body.startsAt, 'startsAt');
  const endsAt = body.endsAt === undefined ? before.endsAt : requiredDateTime(body.endsAt, 'endsAt');
  if (endsAt <= startsAt) throw new HttpError(400, 'VALIDATION_ERROR', 'endsAt must be after startsAt.');
  const projectId = body.projectId === undefined ? before.projectId : (body.projectId || null);
  if (projectId && !exists(db, 'projects', projectId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Project not found.');
  const next = {
    title: body.title === undefined ? before.title : requiredString(body.title, 'title', { max: 180 }),
    description: body.description === undefined ? before.description : optionalString(body.description, 'description', { max: 5000 }),
    eventType: body.eventType === undefined ? before.eventType : enumValue(body.eventType, 'eventType', EVENT_TYPES),
    startsAt, endsAt, allDay: body.allDay === undefined ? before.allDay : bool(body.allDay),
    location: body.location === undefined ? before.location : optionalString(body.location, 'location', { max: 300 }),
    meetingUrl: body.meetingUrl === undefined ? before.meetingUrl : optionalHttpUrl(body.meetingUrl, 'meetingUrl'),
    projectId, notes: body.notes === undefined ? before.notes : optionalString(body.notes, 'notes', { max: 20_000 }),
  };
  transaction(db, () => {
    db.prepare(`UPDATE calendar_events SET title = ?, description = ?, event_type = ?, starts_at = ?, ends_at = ?,
      all_day = ?, location = ?, meeting_url = ?, project_id = ?, notes = ?, updated_at = ? WHERE id = ?`)
      .run(next.title, next.description, next.eventType, next.startsAt, next.endsAt, next.allDay ? 1 : 0,
        next.location, next.meetingUrl, next.projectId, next.notes, nowIso(), id);
    if (body.attendeeIds !== undefined) {
      const attendeeIds = validateAttendees(db, body.attendeeIds, before.organizerId);
      db.prepare('DELETE FROM event_attendees WHERE event_id = ?').run(id);
      const add = db.prepare('INSERT INTO event_attendees (event_id, user_id, response) VALUES (?, ?, ?)');
      for (const attendeeId of attendeeIds) add.run(id, attendeeId, attendeeId === before.organizerId ? 'Accepted' : 'Pending');
    }
    addAudit(db, { actorId: user.id, action: 'calendar.update', entityType: 'calendar_event', entityId: id, before, after: next, ipAddress: ip(req) });
    addActivity(db, { type: 'calendar.updated', actorId: user.id, subjectType: 'calendar_event', subjectId: id, message: `${user.name} updated “${next.title}”` });
  });
  const event = eventById(db, id);
  events.publish('calendar.updated', { event });
  sendJson(res, 200, { event });
  return true;
}

function deleteCalendarEvent({ db, req, res, user, events }, id) {
  const event = requireRecord(eventById(db, id), 'Calendar event');
  if (event.organizerId !== user.id && !isManager(user)) throw new HttpError(403, 'FORBIDDEN', 'You cannot delete this event.');
  transaction(db, () => {
    addAudit(db, { actorId: user.id, action: 'calendar.delete', entityType: 'calendar_event', entityId: id, before: event, ipAddress: ip(req) });
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
  });
  events.publish('calendar.deleted', { id });
  sendJson(res, 200, { ok: true, id });
  return true;
}

async function inviteUser({ db, config, req, res, user, events }) {
  requirePermission(user, 'user:manage');
  const body = await readJson(req, config.bodyLimitBytes);
  const email = requiredString(body.email, 'email', { max: 254 }).toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'VALIDATION_ERROR', 'email is invalid.');
  const name = requiredString(body.name, 'name', { max: 100 });
  const role = enumValue(body.role, 'role', ROLES, 'Intern');
  const title = optionalString(body.title, 'title', { max: 120, fallback: role });
  const departmentId = body.departmentId || null;
  if (departmentId && !exists(db, 'departments', departmentId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Department not found.');
  const generatedPassword = `${randomBytes(12).toString('base64url')}aA1!`;
  const password = body.password === undefined
    ? generatedPassword
    : requiredString(body.password, 'password', { min: 12, max: 256 });
  const id = newId('usr');
  const timestamp = nowIso();
  transaction(db, () => {
    try {
      db.prepare(`INSERT INTO users
        (id, email, password_hash, name, title, role, department_id, availability, last_seen_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'Offline', NULL, ?, ?)`)
        .run(id, email, hashPassword(password), name, title, role, departmentId, timestamp, timestamp);
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) throw new HttpError(409, 'EMAIL_EXISTS', 'That email is already in use.');
      throw error;
    }
    db.prepare(`INSERT INTO user_preferences
      (user_id, theme, compact_mode, email_notifications, desktop_notifications, daily_digest, updated_at)
      VALUES (?, 'dark', 0, 1, 1, 1, ?)`).run(id, timestamp);
    addAudit(db, { actorId: user.id, action: 'user.invite', entityType: 'user', entityId: id, after: { email, name, title, role, departmentId }, ipAddress: ip(req) });
    addActivity(db, { type: 'user.invited', actorId: user.id, subjectType: 'user', subjectId: id, message: `${user.name} invited ${name}` });
  });
  const invited = getUser(db, id);
  events.publish('user.invited', { user: invited });
  sendJson(res, 201, {
    user: invited,
    ...(body.password === undefined ? { temporaryPassword: generatedPassword } : {}),
    message: 'Share the temporary password securely; it is returned only once.',
  });
  return true;
}

function listNotificationRecords({ db, res, url, user }) {
  const notifications = getNotifications(db, user.id, {
    limit: boundedLimit(url, 50, 200), unreadOnly: bool(url.searchParams.get('unread')),
  });
  const unreadCount = db.prepare('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id).count;
  sendJson(res, 200, { notifications, unreadCount: Number(unreadCount) });
  return true;
}

function readNotification({ db, res, user, events }, id) {
  const result = db.prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?').run(nowIso(), id, user.id);
  if (!result.changes) throw new HttpError(404, 'NOT_FOUND', 'Notification not found.');
  events.publish('notification.read', { id }, [user.id]);
  sendJson(res, 200, { ok: true, id });
  return true;
}

async function readNotifications({ db, config, req, res, user, events }) {
  const body = await readJson(req, config.bodyLimitBytes);
  const timestamp = nowIso();
  let count;
  if (Array.isArray(body.ids) && body.ids.length) {
    const ids = [...new Set(body.ids.filter((id) => typeof id === 'string'))].slice(0, 200);
    const placeholders = ids.map(() => '?').join(',');
    count = db.prepare(`UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE user_id = ? AND id IN (${placeholders})`)
      .run(timestamp, user.id, ...ids).changes;
  } else {
    count = db.prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE user_id = ? AND read_at IS NULL').run(timestamp, user.id).changes;
  }
  events.publish('notifications.read', { count: Number(count) }, [user.id]);
  sendJson(res, 200, { ok: true, count: Number(count) });
  return true;
}

function dailyUpdateQuery(db, userId, date) {
  return db.prepare(`SELECT du.id, du.user_id AS userId, u.name AS userName, u.avatar_url AS userAvatar,
    du.update_date AS updateDate, du.yesterday, du.today, du.tomorrow, du.blockers,
    du.created_at AS createdAt, du.updated_at AS updatedAt
    FROM daily_updates du JOIN users u ON u.id = du.user_id WHERE du.user_id = ? AND du.update_date = ?`).get(userId, date);
}

function listDailyUpdates({ db, res, url, user }) {
  const conditions = [];
  const params = [];
  const userId = url.searchParams.get('userId');
  if (userId) { conditions.push('du.user_id = ?'); params.push(userId); }
  else if (bool(url.searchParams.get('mine'))) { conditions.push('du.user_id = ?'); params.push(user.id); }
  const date = url.searchParams.get('date');
  const month = url.searchParams.get('month');
  if (date) { conditions.push('du.update_date = ?'); params.push(optionalDate(date, 'date')); }
  if (month) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, 'VALIDATION_ERROR', 'month must use YYYY-MM.');
    conditions.push("substr(du.update_date, 1, 7) = ?"); params.push(month);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const updates = db.prepare(`SELECT du.id, du.user_id AS userId, u.name AS userName, u.avatar_url AS userAvatar,
    d.name AS departmentName, du.update_date AS updateDate, du.yesterday, du.today, du.tomorrow,
    du.blockers, du.created_at AS createdAt, du.updated_at AS updatedAt
    FROM daily_updates du JOIN users u ON u.id = du.user_id LEFT JOIN departments d ON d.id = u.department_id
    ${where} ORDER BY du.update_date DESC, u.name LIMIT ?`).all(...params, boundedLimit(url, 100, 300));
  sendJson(res, 200, { dailyUpdates: updates, updates });
  return true;
}

function dailyUpdateDetail({ db, res, url, user }, date) {
  const userId = url.searchParams.get('userId') || user.id;
  const update = dailyUpdateQuery(db, userId, date) || null;
  sendJson(res, 200, { dailyUpdate: update, update });
  return true;
}

async function upsertDailyUpdate({ db, config, req, res, user, events }, pathDate = null) {
  const body = await readJson(req, config.bodyLimitBytes);
  const userId = body.userId || user.id;
  if (userId !== user.id && !isManager(user)) throw new HttpError(403, 'FORBIDDEN', 'You can only submit your own daily update.');
  requireRecord(getUser(db, userId), 'Employee');
  const updateDate = optionalDate(pathDate || body.updateDate || new Date().toISOString().slice(0, 10), 'updateDate');
  const before = dailyUpdateQuery(db, userId, updateDate) || null;
  const fields = {
    yesterday: body.yesterday === undefined ? before?.yesterday || '' : optionalString(body.yesterday, 'yesterday', { max: 5000 }),
    today: body.today === undefined ? before?.today || '' : optionalString(body.today, 'today', { max: 5000 }),
    tomorrow: body.tomorrow === undefined ? before?.tomorrow || '' : optionalString(body.tomorrow, 'tomorrow', { max: 5000 }),
    blockers: body.blockers === undefined ? before?.blockers || '' : optionalString(body.blockers, 'blockers', { max: 5000 }),
  };
  if (![fields.yesterday, fields.today, fields.tomorrow, fields.blockers].some(Boolean)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Provide at least one daily update field.');
  }
  const id = before?.id || newId('upd');
  const timestamp = nowIso();
  transaction(db, () => {
    db.prepare(`INSERT INTO daily_updates
      (id, user_id, update_date, yesterday, today, tomorrow, blockers, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, update_date) DO UPDATE SET yesterday = excluded.yesterday,
        today = excluded.today, tomorrow = excluded.tomorrow, blockers = excluded.blockers, updated_at = excluded.updated_at`)
      .run(id, userId, updateDate, fields.yesterday, fields.today, fields.tomorrow, fields.blockers, timestamp, timestamp);
    addAudit(db, { actorId: user.id, action: before ? 'daily_update.update' : 'daily_update.create', entityType: 'daily_update', entityId: id, before, after: { userId, updateDate, ...fields }, ipAddress: ip(req) });
    addActivity(db, { type: 'daily_update.submitted', actorId: user.id, subjectType: 'daily_update', subjectId: id, message: `${user.name} shared a daily update`, metadata: { updateDate, hasBlockers: Boolean(fields.blockers) } });
  });
  const update = dailyUpdateQuery(db, userId, updateDate);
  events.publish('daily_update.updated', { update });
  sendJson(res, before ? 200 : 201, { dailyUpdate: update, update });
  return true;
}

function listReports({ db, res, url }) {
  const conditions = [];
  const params = [];
  const periodType = url.searchParams.get('periodType') || url.searchParams.get('period');
  if (periodType) { enumValue(periodType, 'periodType', ['daily', 'weekly', 'monthly']); conditions.push('r.period_type = ?'); params.push(periodType); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const reports = db.prepare(`SELECT r.*, u.name AS generated_by_name FROM reports r
    JOIN users u ON u.id = r.generated_by ${where} ORDER BY r.created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, boundedLimit(url, 50, 100), boundedOffset(url)).map(hydrateReport);
  sendJson(res, 200, { reports });
  return true;
}

function reportById(db, id) {
  return hydrateReport(db.prepare(`SELECT r.*, u.name AS generated_by_name FROM reports r
    JOIN users u ON u.id = r.generated_by WHERE r.id = ?`).get(id));
}

function reportDetail({ db, res }, id) {
  const report = requireRecord(reportById(db, id), 'Report');
  sendJson(res, 200, { report });
  return true;
}

async function createReport({ db, config, req, res, user, events }) {
  requirePermission(user, 'report:generate');
  const body = await readJson(req, config.bodyLimitBytes);
  const periodType = enumValue(body.periodType ?? body.period, 'periodType', ['daily', 'weekly', 'monthly'], 'daily');
  const anchor = optionalDate(body.anchor ?? body.date, 'anchor') || new Date().toISOString().slice(0, 10);
  const report = await generateReport(db, config, { periodType, anchor, generatedBy: user.id });
  addAudit(db, { actorId: user.id, action: 'report.generate', entityType: 'report', entityId: report.id, after: { periodType, anchor, source: report.source }, ipAddress: ip(req) });
  const activity = addActivity(db, { type: 'report.generated', actorId: user.id, subjectType: 'report', subjectId: report.id, message: `${user.name} generated a ${periodType} report` });
  events.publish('report.generated', { report, activity });
  sendJson(res, 201, { report });
  return true;
}

function deliverReport(res, report, format) {
  if (format === 'csv') {
    const data = reportCsv(report);
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="sapphire-${report.periodType}-${report.periodStart}.csv"`,
      'content-length': Buffer.byteLength(data),
      'cache-control': 'no-store',
    });
    res.end(data);
    return true;
  }
  if (format !== 'json') throw new HttpError(400, 'VALIDATION_ERROR', 'format must be json or csv.');
  const data = JSON.stringify(report, null, 2);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'content-disposition': `attachment; filename="sapphire-${report.periodType}-${report.periodStart}.json"`,
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  res.end(data);
  return true;
}

function exportReport({ db, res, url }, id) {
  const report = requireRecord(reportById(db, id), 'Report');
  return deliverReport(res, report, url.searchParams.get('format') || 'json');
}

async function exportReportFromBody({ db, config, req, res }) {
  const body = await readJson(req, config.bodyLimitBytes);
  const report = requireRecord(reportById(db, requiredString(body.id ?? body.reportId, 'reportId', { max: 100 })), 'Report');
  return deliverReport(res, report, body.format || 'json');
}

function listBackups({ res, user, backups }) {
  requirePermission(user, 'backup:manage');
  sendJson(res, 200, { backups: backups.list() });
  return true;
}

async function createBackup({ config, req, res, user, backups }) {
  requirePermission(user, 'backup:manage');
  const body = await readJson(req, config.bodyLimitBytes);
  const month = body.month || new Date().toISOString().slice(0, 7);
  const item = await backups.create({ month, force: bool(body.force), suffix: body.suffix || '' });
  sendJson(res, 201, { backup: item });
  return true;
}

function downloadBackup({ res, user, backups }, name) {
  requirePermission(user, 'backup:manage');
  backups.download(res, name);
  return true;
}

async function exportMonthlyBackup({ res, url, user, backups }) {
  requirePermission(user, 'backup:manage');
  const month = url.searchParams.get('month') || new Date().toISOString().slice(0, 7);
  const item = await backups.create({ month });
  backups.download(res, item.name);
  return true;
}

function listAudit({ db, res, url, user }) {
  requirePermission(user, 'audit:read');
  const rows = db.prepare(`SELECT a.id, a.actor_id AS actorId, u.name AS actorName, a.action,
    a.entity_type AS entityType, a.entity_id AS entityId, a.before_json AS beforeJson,
    a.after_json AS afterJson, a.ip_address AS ipAddress, a.created_at AS createdAt
    FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.created_at DESC LIMIT ? OFFSET ?`)
    .all(boundedLimit(url, 100, 300), boundedOffset(url));
  const audit = rows.map(({ beforeJson, afterJson, ...row }) => {
    let before = null;
    let after = null;
    try { before = beforeJson ? JSON.parse(beforeJson) : null; } catch { /* ignore corrupt historical payload */ }
    try { after = afterJson ? JSON.parse(afterJson) : null; } catch { /* ignore corrupt historical payload */ }
    return { ...row, before, after };
  });
  sendJson(res, 200, { audit, logs: audit });
  return true;
}

async function updateSettings({ db, config, req, res, user, events }) {
  if (!isExecutive(user)) throw new HttpError(403, 'FORBIDDEN', 'Only executives can change workspace settings.');
  const body = await readJson(req, config.bodyLimitBytes);
  const allowedKeys = ['workspace', 'reporting'];
  const updates = body.key ? { [body.key]: body.value } : body;
  for (const [key, value] of Object.entries(updates)) {
    if (!allowedKeys.includes(key)) throw new HttpError(400, 'VALIDATION_ERROR', `Unsupported settings group: ${key}.`);
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new HttpError(400, 'VALIDATION_ERROR', `${key} must be an object.`);
    const encoded = JSON.stringify(value);
    if (encoded.length > 10_000) throw new HttpError(400, 'VALIDATION_ERROR', `${key} settings are too large.`);
    const beforeRow = db.prepare('SELECT value_json AS valueJson FROM organization_settings WHERE key = ?').get(key);
    let previous = {};
    try { previous = beforeRow ? JSON.parse(beforeRow.valueJson) : {}; } catch { previous = {}; }
    const merged = { ...previous, ...value };
    db.prepare(`INSERT INTO organization_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(key, JSON.stringify(merged), user.id, nowIso());
    addAudit(db, { actorId: user.id, action: 'settings.update', entityType: 'organization_settings', entityId: key, before: previous, after: merged, ipAddress: ip(req) });
  }
  const settings = getOrganizationSettings(db);
  events.publish('settings.updated', { settings });
  sendJson(res, 200, { settings });
  return true;
}

function listLeads({ db, res, url }) {
  const nicheFilter = url.searchParams.get('niche');
  const stageFilter = url.searchParams.get('stage');
  const query = url.searchParams.get('q');

  let sql = 'SELECT * FROM leads WHERE 1=1';
  const params = [];
  if (nicheFilter && nicheFilter !== 'all') {
    sql += ' AND niche LIKE ?';
    params.push(`%${nicheFilter}%`);
  }
  if (stageFilter && stageFilter !== 'all') {
    sql += ' AND stage = ?';
    params.push(stageFilter);
  }
  if (query) {
    sql += ' AND (brand LIKE ? OR contact_name LIKE ? OR website LIKE ?)';
    params.push(`%${query}%`, `%${query}%`, `%${query}%`);
  }
  sql += ' ORDER BY score DESC, created_at DESC LIMIT 300';

  const rows = db.prepare(sql).all(...params);
  const total = db.prepare('SELECT COUNT(*) AS count FROM leads').get().count;
  const stages = db.prepare('SELECT stage, COUNT(*) AS count FROM leads GROUP BY stage').all();

  const industryStats = [
    { name: 'Pet Nutrition & Canine Care', count: 48, replyRate: '38%', status: '🚀 Top Performing · Double Down' },
    { name: 'Anti-Aging & Joint Care', count: 45, replyRate: '32%', status: '🔥 High Engagement' },
    { name: 'Gut Health & Probiotics', count: 39, replyRate: '27%', status: '⚡ Consistent Margin Recapture' },
    { name: 'Herbal Remedies & Botanicals', count: 35, replyRate: '22%', status: '📦 High FOB Savings' },
    { name: 'Neuropathy & Recovery', count: 25, replyRate: '29%', status: '🎯 Strong Pain Hook' },
  ];

  const analytics = {
    topPerformingNiche: 'Pet Nutrition & Dog Supplements (38% reply rate)',
    topAngle: 'Mobile checkout drop-off + Guangdong packaging margin recapture',
    worstAngle: 'Generic agency pitch without specific product material mentions',
    recommendation: 'Increase Pet Nutrition and Anti-Aging outbound volume by 50% this week; founders respond 3.1x faster to factory BOM teardowns.',
  };

  sendJson(res, 200, {
    leads: rows,
    total,
    stages,
    industries: industryStats,
    analytics,
  });
  return true;
}

async function updateLead({ db, config, req, res }, id) {
  const body = await readJson(req, config.bodyLimitBytes);
  const existing = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  if (!existing) throw new HttpError(404, 'NOT_FOUND', 'Lead not found.');

  const stage = body.stage || existing.stage;
  const ownerId = body.ownerId || existing.owner_id;
  const now = nowIso();

  db.prepare('UPDATE leads SET stage = ?, owner_id = ?, updated_at = ? WHERE id = ?')
    .run(stage, ownerId, now, id);

  const updated = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  sendJson(res, 200, { lead: updated });
  return true;
}

function listContentCalendar({ db, res, url }) {
  const channel = url.searchParams.get('channel');
  let sql = 'SELECT * FROM content_calendar WHERE 1=1';
  const params = [];
  if (channel && channel !== 'all') {
    sql += ' AND channel = ?';
    params.push(channel);
  }
  sql += ' ORDER BY post_date ASC';

  const rows = db.prepare(sql).all(...params);
  const total = db.prepare('SELECT COUNT(*) AS count FROM content_calendar').get().count;
  const linkedinCount = db.prepare("SELECT COUNT(*) AS count FROM content_calendar WHERE channel = 'linkedin'").get().count;
  const instagramCount = db.prepare("SELECT COUNT(*) AS count FROM content_calendar WHERE channel = 'instagram'").get().count;
  const inProductionCount = db.prepare("SELECT COUNT(*) AS count FROM content_calendar WHERE status = 'In Production'").get().count;

  sendJson(res, 200, {
    posts: rows,
    total,
    summary: {
      linkedinCount,
      instagramCount,
      inProductionCount,
      scheduledCount: total - inProductionCount,
    },
  });
  return true;
}
