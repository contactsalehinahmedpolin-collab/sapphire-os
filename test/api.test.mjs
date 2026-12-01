import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { config as defaultConfig } from '../src/config.mjs';
import { createApp } from '../src/server.mjs';

class CookieClient {
  #cookies = new Map();

  constructor(baseUrl) {
    this.baseUrl = baseUrl;
  }

  get cookieHeader() {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  async request(pathname, { json, headers: suppliedHeaders, ...options } = {}) {
    const headers = new Headers(suppliedHeaders || {});
    if (this.#cookies.size) headers.set('cookie', this.cookieHeader);
    if (json !== undefined) {
      headers.set('content-type', 'application/json');
      options.body = JSON.stringify(json);
    }
    if (options.method && !['GET', 'HEAD'].includes(options.method.toUpperCase()) && !headers.has('origin')) {
      headers.set('origin', this.baseUrl);
    }

    const response = await fetch(new URL(pathname, this.baseUrl), { ...options, headers });
    const setCookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
    for (const value of setCookies) {
      const pair = value.split(';', 1)[0];
      const separator = pair.indexOf('=');
      if (separator < 1) continue;
      const name = pair.slice(0, separator);
      const cookieValue = pair.slice(separator + 1);
      if (cookieValue) this.#cookies.set(name, cookieValue);
      else this.#cookies.delete(name);
    }
    return response;
  }

  async json(pathname, options) {
    const response = await this.request(pathname, options);
    const payload = await response.json();
    return { response, payload };
  }
}

function assertApiError(result, status, code) {
  assert.equal(result.response.status, status);
  assert.equal(result.response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(result.payload.error?.code, code);
  assert.equal(typeof result.payload.error?.message, 'string');
  assert.ok(result.payload.error.message.length > 0);
  assert.match(result.payload.error.requestId, /^[0-9a-f-]{36}$/i);
}

describe('Sapphire OS HTTP application', { concurrency: false }, () => {
  let app;
  let baseUrl;
  let temporaryDirectory;
  let founderPromise;
  let memberPromise;

  before(async () => {
    temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'sapphire-os-test-'));
    app = await createApp({
      ...defaultConfig,
      env: 'test',
      host: '127.0.0.1',
      port: 0,
      databasePath: path.join(temporaryDirectory, 'sapphire-os.sqlite'),
      backupDirectory: path.join(temporaryDirectory, 'backups'),
      publicDirectory: defaultConfig.publicDirectory,
      secureCookies: false,
      openAiApiKey: '',
    });
    await new Promise((resolve, reject) => {
      app.server.once('error', reject);
      app.server.listen(0, '127.0.0.1', resolve);
    });
    const address = app.server.address();
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    if (app) await app.close();
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
  });

  async function login(email) {
    const client = new CookieClient(baseUrl);
    const result = await client.json('/api/auth/login', {
      method: 'POST',
      json: { email, password: 'Sapphire2026!' },
    });
    assert.equal(result.response.status, 200);
    assert.equal(result.payload.user.email, email);
    assert.match(client.cookieHeader, /^sapphire_session=/);
    return client;
  }

  function founder() {
    founderPromise ||= login('founder@sapphirelead.com');
    return founderPromise;
  }

  function member() {
    memberPromise ||= login('member@sapphirelead.com');
    return memberPromise;
  }

  test('health, static application, asset delivery, and security headers work without authentication', async () => {
    const client = new CookieClient(baseUrl);
    const health = await client.json('/api/health');
    assert.equal(health.response.status, 200);
    assert.equal(health.payload.status, 'ok');
    assert.equal(health.payload.service, 'Sapphire OS');
    assert.doesNotThrow(() => new Date(health.payload.time).toISOString());
    assert.equal(health.response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.response.headers.get('x-frame-options'), 'DENY');
    assert.match(health.response.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(health.response.headers.get('x-request-id'), /^[0-9a-f-]{36}$/i);

    const page = await client.request('/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    const html = await page.text();
    assert.match(html, /<title>Sapphire OS<\/title>/);
    assert.match(html, /src="\/js\/app\.js"/);

    const asset = await client.request('/assets/sapphire-lead.jpeg');
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('content-type'), 'image/jpeg');
    assert.ok((await asset.arrayBuffer()).byteLength > 30_000);
  });

  test('protected APIs reject unauthenticated and cross-origin mutations with structured errors', async () => {
    const client = new CookieClient(baseUrl);
    const denied = await client.json('/api/bootstrap');
    assertApiError(denied, 401, 'UNAUTHENTICATED');

    const crossOrigin = await client.json('/api/auth/login', {
      method: 'POST',
      headers: { origin: 'https://attacker.invalid' },
      json: { email: 'founder@sapphirelead.com', password: 'Sapphire2026!' },
    });
    assertApiError(crossOrigin, 403, 'ORIGIN_REJECTED');
  });

  test('invalid login is a single rate-independent check with a stable error envelope', async () => {
    const client = new CookieClient(baseUrl);
    const result = await client.json('/api/auth/login', {
      method: 'POST',
      json: { email: 'founder@sapphirelead.com', password: 'DefinitelyWrong!' },
    });
    assertApiError(result, 401, 'INVALID_CREDENTIALS');
    assert.equal(result.response.headers.has('retry-after'), false);
    assert.match(result.response.headers.get('x-ratelimit-remaining'), /^\d+$/);
    assert.doesNotMatch(JSON.stringify(result.payload), /DefinitelyWrong/);
  });

  test('Founder login, session, and bootstrap expose the complete persisted workspace shape', async () => {
    const client = await founder();
    const session = await client.json('/api/session');
    assert.equal(session.response.status, 200);
    assert.equal(session.payload.user.id, 'usr_founder');
    assert.equal(session.payload.user.role, 'Founder');
    assert.deepEqual(session.payload.permissions, {
      canAssignTasks: true,
      canManageUsers: true,
      canManageDepartments: true,
      canManageProjects: true,
      canGenerateReports: true,
      canReadAudit: true,
      canManageBackups: true,
    });

    const boot = await client.json('/api/bootstrap');
    assert.equal(boot.response.status, 200);
    for (const key of [
      'tasks', 'users', 'employees', 'departments', 'projects', 'reports', 'activity',
      'calendar', 'events', 'deadlines', 'notifications',
    ]) {
      assert.ok(Array.isArray(boot.payload[key]), `${key} should be an array`);
    }
    assert.ok(boot.payload.tasks.length >= 10);
    assert.ok(boot.payload.users.length >= 10);
    assert.ok(boot.payload.departments.length >= 5);
    assert.ok(boot.payload.projects.length >= 3);
    assert.ok(boot.payload.reports.length >= 1);
    assert.equal(boot.payload.users.some((user) => 'passwordHash' in user || 'password_hash' in user), false);
    assert.equal(typeof boot.payload.dashboard.stats.overallProductivity, 'number');
    assert.equal(boot.payload.settings.workspace.companyName, 'Sapphire Lead');
  });

  test('operations command center persists attendance, clients, meetings, knowledge, and KPI data', async () => {
    const client = await founder();
    const initial = await client.json('/api/operations');
    assert.equal(initial.response.status, 200);
    assert.ok(initial.payload.operations.clients.length >= 3);
    assert.ok(initial.payload.operations.meetings.length >= 1);
    assert.equal(typeof initial.payload.operations.metrics.attendanceRate, 'number');

    const meeting = await client.json('/api/operations/meetings', {
      method: 'POST',
      json: { title: 'Test operating review', meetingDate: '2026-07-20', source: 'Fathom', summary: 'Owners and priorities confirmed.', actionItems: 'Founder: approve next step.' },
    });
    assert.equal(meeting.response.status, 201);
    const knowledge = await client.json('/api/operations/knowledge', {
      method: 'POST',
      json: { itemType: 'Decision', title: 'Test decision record', status: 'Active', content: 'Sapphire OS remains the source of truth.' },
    });
    assert.equal(knowledge.response.status, 201);
    const clientRecord = await client.json('/api/operations/clients', {
      method: 'POST',
      json: { name: 'Verification Client', ownerId: 'usr_success', status: 'Onboarding', health: 79, monthlyRevenue: 4000, nextMilestone: 'Complete intake' },
    });
    assert.equal(clientRecord.response.status, 201);
    const attendance = await client.json('/api/operations/attendance', {
      method: 'POST',
      json: { userId: 'usr_member', attendanceDate: '2026-07-20', status: 'Late', minutesLate: 4, reason: 'Transit delay' },
    });
    assert.equal(attendance.response.status, 201);
    const kpi = await client.json('/api/operations/kpis', {
      method: 'POST',
      json: { metric: 'Verification KPI', category: 'Operations', ownerId: 'usr_founder', period: '2026-07', target: 10, actual: 8, unit: 'number' },
    });
    assert.equal(kpi.response.status, 201);
    const refreshed = await client.json('/api/operations');
    assert.ok(refreshed.payload.operations.meetings.some((item) => item.title === 'Test operating review'));
    assert.ok(refreshed.payload.operations.knowledge.some((item) => item.title === 'Test decision record'));
    assert.ok(refreshed.payload.operations.clients.some((item) => item.name === 'Verification Client'));
    assert.ok(refreshed.payload.operations.attendance.some((item) => item.minutesLate === 4));
    assert.ok(refreshed.payload.operations.kpis.some((item) => item.metric === 'Verification KPI'));

    const contributor = await member();
    const denied = await contributor.json('/api/operations/kpis', {
      method: 'POST', json: { metric: 'Unauthorized KPI', category: 'Test' },
    });
    assertApiError(denied, 403, 'FORBIDDEN');
  });

  test('contributor RBAC denies assignment to another user and backup administration', async () => {
    const client = await member();
    const assign = await client.json('/api/tasks', {
      method: 'POST',
      json: { title: 'Contributor must not assign this', ownerId: 'usr_designer' },
    });
    assertApiError(assign, 403, 'FORBIDDEN');

    const backups = await client.json('/api/backups');
    assertApiError(backups, 403, 'FORBIDDEN');

    const project = await client.json('/api/projects', {
      method: 'POST',
      json: { name: 'Unauthorized project', projectKey: 'NOPE' },
    });
    assertApiError(project, 403, 'FORBIDDEN');
  });

  test('task lifecycle persists create, update, blocker validation, completion, comments, detail, and search', async () => {
    const client = await founder();
    const title = 'Integration quality gate 8472';
    const created = await client.json('/api/tasks', {
      method: 'POST',
      json: {
        title,
        description: 'Exercise the complete task API contract.',
        ownerId: 'usr_member',
        departmentId: 'dep_eng',
        projectId: 'prj_os',
        priority: 'Urgent',
        status: 'Todo',
        plannedDate: '2026-07-20',
        deadline: '2026-07-22',
        estimateMinutes: 75,
      },
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.payload.task.title, title);
    assert.equal(created.payload.task.ownerId, 'usr_member');
    assert.equal(created.payload.task.status, 'Todo');
    const taskId = created.payload.task.id;

    const updated = await client.json(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      json: { description: 'Updated acceptance criteria.', priority: 'High', estimateMinutes: 90 },
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.payload.task.description, 'Updated acceptance criteria.');
    assert.equal(updated.payload.task.priority, 'High');
    assert.equal(updated.payload.task.estimateMinutes, 90);

    const missingReason = await client.json(`/api/tasks/${encodeURIComponent(taskId)}/status`, {
      method: 'POST',
      json: { status: 'Blocked' },
    });
    assertApiError(missingReason, 400, 'VALIDATION_ERROR');

    const blocked = await client.json(`/api/tasks/${encodeURIComponent(taskId)}/status`, {
      method: 'POST',
      json: { status: 'Blocked', reason: 'Waiting for a deterministic fixture.' },
    });
    assert.equal(blocked.response.status, 200);
    assert.equal(blocked.payload.task.status, 'Blocked');
    assert.equal(blocked.payload.task.blockedReason, 'Waiting for a deterministic fixture.');

    const completed = await client.json(`/api/tasks/${encodeURIComponent(taskId)}/status`, {
      method: 'POST',
      json: { status: 'Completed' },
    });
    assert.equal(completed.response.status, 200);
    assert.equal(completed.payload.task.status, 'Completed');
    assert.equal(completed.payload.task.blockedReason, '');
    assert.doesNotThrow(() => new Date(completed.payload.task.completedAt).toISOString());

    const comment = await client.json(`/api/tasks/${encodeURIComponent(taskId)}/comments`, {
      method: 'POST',
      json: { body: 'Searchable integration comment 8472.' },
    });
    assert.equal(comment.response.status, 201);
    assert.equal(comment.payload.comment.body, 'Searchable integration comment 8472.');

    const detail = await client.json(`/api/tasks/${encodeURIComponent(taskId)}`);
    assert.equal(detail.response.status, 200);
    assert.equal(detail.payload.task.id, taskId);
    assert.ok(detail.payload.comments.some((item) => item.id === comment.payload.comment.id));
    assert.ok(detail.payload.history.some((item) => item.type === 'task.completed'));
    assert.ok(detail.payload.history.some((item) => item.type === 'task.blocked'));

    const search = await client.json('/api/search?q=8472');
    assert.equal(search.response.status, 200);
    assert.ok(search.payload.results.tasks.some((item) => item.id === taskId));
    assert.ok(search.payload.results.comments.some((item) => item.id === comment.payload.comment.id));
    assert.ok(search.payload.total >= 2);
  });

  test('presence and preferences update the contributor session state', async () => {
    const client = await member();
    const presence = await client.json('/api/presence', {
      method: 'POST',
      json: { status: 'blocked', statusMessage: 'Running integration checks' },
    });
    assert.equal(presence.response.status, 200);
    assert.equal(presence.payload.user.availability, 'Blocked');
    assert.equal(presence.payload.user.statusMessage, 'Running integration checks');

    const preferences = await client.json('/api/me/preferences', {
      method: 'PATCH',
      json: {
        theme: 'system',
        compactMode: true,
        emailNotifications: false,
        desktopNotifications: false,
        dailyDigest: false,
      },
    });
    assert.equal(preferences.response.status, 200);
    assert.deepEqual(
      {
        theme: preferences.payload.preferences.theme,
        compactMode: preferences.payload.preferences.compactMode,
        emailNotifications: preferences.payload.preferences.emailNotifications,
        desktopNotifications: preferences.payload.preferences.desktopNotifications,
        dailyDigest: preferences.payload.preferences.dailyDigest,
      },
      {
        theme: 'system', compactMode: true, emailNotifications: false,
        desktopNotifications: false, dailyDigest: false,
      },
    );

    const session = await client.json('/api/session');
    assert.equal(session.payload.user.availability, 'Blocked');
    assert.equal(session.payload.preferences.theme, 'system');
    assert.equal(session.payload.preferences.compactMode, true);
  });

  test('Founder can create and update a project, and a contributor can persist a calendar event', async () => {
    const founderClient = await founder();
    const createdProject = await founderClient.json('/api/projects', {
      method: 'POST',
      json: {
        name: 'Integration readiness',
        projectKey: 'QA8472',
        description: 'Project created by the native test suite.',
        status: 'Active',
        health: 'On Track',
        ownerId: 'usr_founder',
        departmentId: 'dep_eng',
        startDate: '2026-07-20',
        dueDate: '2026-08-01',
        progress: 10,
      },
    });
    assert.equal(createdProject.response.status, 201);
    const projectId = createdProject.payload.project.id;
    assert.equal(createdProject.payload.project.projectKey, 'QA8472');

    const updatedProject = await founderClient.json(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      json: { health: 'At Risk', progress: 40 },
    });
    assert.equal(updatedProject.response.status, 200);
    assert.equal(updatedProject.payload.project.health, 'At Risk');
    assert.equal(updatedProject.payload.project.progress, 40);

    const memberClient = await member();
    const rejectedEvent = await memberClient.json('/api/calendar', {
      method: 'POST',
      json: {
        title: 'Unsafe meeting link',
        startsAt: '2026-07-23T08:00:00.000Z',
        endsAt: '2026-07-23T08:30:00.000Z',
        meetingUrl: 'javascript:alert(1)',
      },
    });
    assert.equal(rejectedEvent.response.status, 400);
    assert.equal(rejectedEvent.payload.error.code, 'VALIDATION_ERROR');

    const eventCreated = await memberClient.json('/api/calendar/events', {
      method: 'POST',
      json: {
        title: 'Integration review',
        description: 'Validate persisted calendar behavior.',
        eventType: 'Review',
        startsAt: '2026-07-23T09:00:00.000Z',
        endsAt: '2026-07-23T10:00:00.000Z',
        projectId,
        attendeeIds: ['usr_founder'],
        location: 'Test room',
        meetingUrl: 'https://meet.example.com/integration-review',
      },
    });
    assert.equal(eventCreated.response.status, 201);
    assert.equal(eventCreated.payload.event.organizerId, 'usr_member');
    assert.equal(eventCreated.payload.event.meetingUrl, 'https://meet.example.com/integration-review');
    assert.ok(eventCreated.payload.event.attendees.some((attendee) => attendee.id === 'usr_founder'));
    const eventId = eventCreated.payload.event.id;

    const eventUpdated = await memberClient.json(`/api/calendar/events/${encodeURIComponent(eventId)}`, {
      method: 'PATCH',
      json: { location: 'Updated test room' },
    });
    assert.equal(eventUpdated.response.status, 200);
    assert.equal(eventUpdated.payload.event.location, 'Updated test room');

    const calendar = await memberClient.json('/api/calendar?month=2026-07');
    assert.equal(calendar.response.status, 200);
    assert.equal(calendar.payload.range.start, '2026-07-01');
    assert.ok(calendar.payload.events.some((event) => event.id === eventId));
  });

  test('daily reports remain deterministic, persist, and export as CSV without network access', async () => {
    const client = await founder();
    const generated = await client.json('/api/reports/generate', {
      method: 'POST',
      json: { period: 'daily', anchor: '2026-07-20' },
    });
    assert.equal(generated.response.status, 201);
    assert.equal(generated.payload.report.periodType, 'daily');
    assert.equal(generated.payload.report.periodStart, '2026-07-20');
    assert.equal(generated.payload.report.periodEnd, '2026-07-20');
    assert.equal(generated.payload.report.source, 'deterministic');
    assert.equal(generated.payload.report.providerError, '');
    assert.match(generated.payload.report.summary, /Daily operating summary/);
    assert.equal(typeof generated.payload.report.metrics.tasks.total, 'number');
    const reportId = generated.payload.report.id;

    const reports = await client.json('/api/reports?period=daily');
    assert.equal(reports.response.status, 200);
    assert.ok(reports.payload.reports.some((report) => report.id === reportId));

    const exported = await client.request(`/api/reports/${encodeURIComponent(reportId)}/export?format=csv`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type'), /^text\/csv/);
    assert.match(exported.headers.get('content-disposition'), /\.csv"$/);
    const csv = await exported.text();
    assert.match(csv, /"Sapphire OS report"/);
    assert.match(csv, /"Tasks total"/);
    assert.match(csv, /"deterministic"/);
  });

  test('Founder creates, lists, and downloads a valid monthly SQLite backup', async () => {
    const client = await founder();
    const created = await client.json('/api/backups', {
      method: 'POST',
      json: { month: '2026-02', suffix: 'integration', force: true },
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.payload.backup.name, 'sapphire-os-2026-02-integration.sqlite');
    assert.ok(created.payload.backup.size > 0);

    const listed = await client.json('/api/backups');
    assert.equal(listed.response.status, 200);
    assert.ok(listed.payload.backups.some((backup) => backup.name === created.payload.backup.name));

    const downloaded = await client.request(`/api/backups/${encodeURIComponent(created.payload.backup.name)}/download`);
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get('content-type'), 'application/vnd.sqlite3');
    assert.match(downloaded.headers.get('content-disposition'), /sapphire-os-2026-02-integration\.sqlite/);
    const bytes = new Uint8Array(await downloaded.arrayBuffer());
    assert.ok(bytes.byteLength > 4_096);
    assert.equal(Buffer.from(bytes.subarray(0, 16)).toString('utf8'), 'SQLite format 3\u0000');
  });

  test('Founder can inspect audit history and database triggers keep audit rows immutable', async () => {
    const client = await founder();
    const result = await client.json('/api/audit?limit=300');
    assert.equal(result.response.status, 200);
    assert.ok(Array.isArray(result.payload.audit));
    assert.ok(result.payload.audit.some((entry) => entry.action === 'task.create'));
    assert.ok(result.payload.audit.some((entry) => entry.action === 'report.generate'));
    assert.ok(result.payload.audit.some((entry) => entry.action === 'preferences.update'));
    assert.equal(result.payload.audit.some((entry) => 'passwordHash' in (entry.after || {})), false);

    const auditId = result.payload.audit[0].id;
    assert.throws(
      () => app.db.prepare('UPDATE audit_logs SET action = ? WHERE id = ?').run('tampered', auditId),
      /audit logs are immutable/,
    );
    assert.throws(
      () => app.db.prepare('DELETE FROM audit_logs WHERE id = ?').run(auditId),
      /audit logs are immutable/,
    );
  });
});
