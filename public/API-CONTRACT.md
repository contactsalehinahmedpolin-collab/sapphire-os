# Sapphire OS browser API contract

This document records the API surface consumed by the dependency-free SPA in `public/`. All requests use same-origin session cookies and JSON unless an export endpoint returns a download.

## Conventions

- Browser sends `credentials: same-origin`.
- Successful JSON responses may wrap the record in its resource name, for example `{ "task": { ... } }`.
- Validation and authorization failures use `{ "error": { "code", "message", "details" } }`.
- `401` signs the user out. `403` leaves the current screen intact and shows an access error.
- Task status values sent to the API: `Todo`, `In Progress`, `Review`, `Completed`, `Blocked`, `Cancelled`, `Archived`.
- Priorities sent to the API: `Low`, `Medium`, `High`, `Urgent`.
- Availability values: `Available`, `Busy`, `In Meeting`, `Offline`, `Blocked`.
- Project statuses: `Planned`, `Active`, `On Hold`, `Completed`, `Cancelled`, `Archived`.
- Project health: `On Track`, `At Risk`, `Off Track`.

## Authentication and startup

### `GET /api/session`

Returns `{ user, preferences, permissions }`. If this path is not implemented and returns exactly `404`, the client tries `GET /api/auth/me` once. A `401` is treated as signed out.

### `POST /api/auth/login`

Body: `{ email, password, remember }`. Returns `{ user, preferences }` and establishes the session cookie.

### `POST /api/auth/logout`

Ends the current session.

### `GET /api/bootstrap`

The initial authenticated workspace payload:

```json
{
  "user": {},
  "preferences": {},
  "permissions": {
    "canAssignTasks": true,
    "canManageUsers": true,
    "canManageDepartments": true,
    "canManageProjects": true,
    "canGenerateReports": true,
    "canReadAudit": true,
    "canManageBackups": true
  },
  "dashboard": { "stats": {} },
  "tasks": [],
  "users": [],
  "departments": [],
  "projects": [],
  "reports": [],
  "activity": [],
  "calendar": [],
  "notifications": []
}
```

The client handles empty arrays honestly and does not synthesize sample records.

## Tasks and comments

- `POST /api/tasks` — create a task.
- `GET /api/tasks/:id` — returns `{ task, comments, history }`; called whenever the detail drawer opens.
- `PATCH /api/tasks/:id` — update fields.
- `DELETE /api/tasks/:id` — supported by the API client, though the UI prefers archival.
- `POST /api/tasks/:id/status` with `{ status, reason? }` — complete, reopen, block, unblock, or archive.
- `POST /api/tasks/:id/comments` with `{ body }` — add a comment. The client reloads task detail after saving.

Task write shape:

```json
{
  "title": "Publish campaign landing page",
  "description": "...",
  "ownerId": "usr_...",
  "departmentId": "dep_...",
  "projectId": "prj_...",
  "priority": "High",
  "status": "In Progress",
  "plannedDate": "2026-07-20",
  "deadline": "2026-07-22",
  "estimateMinutes": 120
}
```

## Search and live updates

### `GET /api/search?q=...`

Returns `{ results: { tasks, users, projects, departments, comments } }`. A comment result must include `taskId` so opening it can load the parent task.

### `GET /api/events`

Server-Sent Events. The client listens to named events including:

- `task.created`, `task.updated`, `task.commented`
- `user.invited`, `user.updated`, `presence.updated`
- `department.created`, `department.updated`, `department.deleted`
- `project.created`, `project.updated`
- `calendar.created`, `calendar.updated`, `calendar.deleted`
- `report.generated`
- `notification.read`, `notifications.read`
- `daily_update.updated`, `settings.updated`

The native `EventSource` reconnect behavior is retained. The shell shows an honest reconnecting indicator when the stream drops.

## People, presence, and preferences

- `PATCH /api/me` with editable profile values.
- `POST /api/presence` with `{ availability }`.
- `PATCH /api/me/preferences` with only these persisted fields: `{ theme, compactMode, emailNotifications, desktopNotifications, dailyDigest }`.
- `POST /api/users/invite` with `{ name, email, role, departmentId? }`. When returned, `temporaryPassword` is displayed once in a secure-sharing dialog.
- `PATCH /api/users/:id` for authorized role changes.

## Departments and projects

- `POST /api/departments` with `{ name, description }`.
- `POST /api/projects` and `PATCH /api/projects/:id`.

Project write shape:

```json
{
  "name": "Website launch",
  "projectKey": "WEB24",
  "description": "...",
  "ownerId": "usr_...",
  "departmentId": "dep_...",
  "dueDate": "2026-08-03",
  "status": "Active",
  "health": "On Track"
}
```

## Calendar

- `GET /api/calendar?month=YYYY-MM` returns `{ events, deadlines, range }`. The UI combines these records with task planned dates and deadlines already present in bootstrap.
- `POST /api/calendar` creates a meeting, review, deadline, company event, or focus block with `{ title, description, eventType, startsAt, endsAt, location, meetingUrl, projectId, attendeeIds }`.

Event records use `startsAt` and `endsAt`; the server adds the organizer to the attendee list and creates invitation notifications for other attendees.

## Notifications

- `GET /api/notifications` — optional refresh endpoint.
- `PATCH /api/notifications/:id` with `{ read: true }`.
- `PATCH /api/notifications/read-all` with `{}`.

Notification records use `{ id, type, title, body, targetType, targetId, readAt, createdAt }`.

## Reports and exports

- `POST /api/reports/generate` with `{ period }`, where period is `daily`, `weekly`, or `monthly`.
- `GET /api/reports/:id/export?format=csv` — returns a CSV attachment.

Reports use `periodType`, `summary`, `metrics`, `source`, and `createdAt`. When `source` starts with `openai:`, the UI labels it “AI generated”; deterministic reports are labeled “Sapphire summary.”

## Operations command center

- `GET /api/operations` returns `{ operations: { metrics, clients, attendance, meetings, knowledge, kpis } }`.
- `POST /api/operations/clients` records client ownership, status, health, recurring revenue, and the next milestone.
- `POST /api/operations/attendance` records an employee as `Present`, `Late`, `Absent`, or `Excused` for a date and optional calendar event.
- `POST /api/operations/meetings` stores structured meeting intelligence: source, recording URL, transcript, summary, decisions, action items, and risks.
- `POST /api/operations/knowledge` stores an `SOP`, `Policy`, `Decision`, `Template`, or `Process` with owner, status, review date, and tags.
- `POST /api/operations/kpis` creates or updates the owner’s metric for a period using metric, category, target, actual, and unit.

Operational writes require a manager, People administrator, or executive role and create an audit record. Founder access includes every command-center operation.

## Backups and audit

- `GET /api/backups/export?month=YYYY-MM` — authorized monthly SQLite archive download. The browser uses the server-provided `Content-Disposition` filename.
- `GET /api/audit?limit=200` — loaded on demand when an authorized user opens the read-only Audit tab.

The SPA hides administrative controls when their corresponding permission is false and still handles a server-side `403` if permissions change while the page is open.
