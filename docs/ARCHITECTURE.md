# Architecture and data model

## System shape

Sapphire OS is a dependency-free Node.js 24 application. One Node process serves the browser application, exposes the JSON API and live-event stream, and owns a local SQLite database.

```text
Browser
  ├── static HTML, CSS, and ES modules
  ├── same-origin JSON requests
  └── Server-Sent Events connection
             │
             ▼
Node.js 24 process
  ├── static file handler
  ├── REST handlers and RBAC
  ├── live-event broadcaster
  ├── report generator
  └── SQLite access
             │
             ▼
Persistent SQLite database and local backup directory
```

The server uses only Node built-ins, principally `node:http`, `node:sqlite`, `node:crypto`, `node:fs`, and the native `fetch` implementation. There is no compile or bundle step and no runtime package download.

## Runtime boundaries

### Browser application

The frontend is a same-origin single-page application made from browser ES modules. It renders server data, performs mutations through the API, and refreshes relevant data after live events. It does not connect directly to SQLite and is not trusted to enforce permissions.

### Application server

The Node process is responsible for:

- HTTP parsing, static assets, JSON responses, and downloads
- Authentication and server-side authorization
- Input validation and request-size limits
- Transactions and parameterized SQLite statements
- Activity, notification, and audit records
- Report generation and optional OpenAI enrichment
- Live update fan-out through Server-Sent Events (SSE)

### Database

SQLite is the source of truth. Startup enables foreign-key enforcement, WAL journaling, `synchronous=NORMAL`, and a five-second busy timeout. Schema creation is idempotent and runs when the database is opened. Expired sessions are purged on startup.

This design is deliberately optimized for a single application process and persistent local volume. It is not a horizontally scaled architecture. Running several independent Node processes against one database would also fragment in-memory SSE delivery.

## Data conventions

- Primary keys are text identifiers with a readable prefix and UUID-derived suffix for newly created records.
- Timestamps are stored as ISO 8601 UTC strings.
- Date-only planning fields use `YYYY-MM-DD` strings.
- Boolean values are stored as constrained SQLite integers.
- Small structured payloads and metric snapshots are serialized into JSON text columns.
- Foreign keys define deletion behavior explicitly. User or department removal generally preserves operational records by setting optional ownership links to `NULL`; dependent sessions, comments, notifications, and attendance links cascade where appropriate.

## Schema

| Table | Purpose and important relationships |
| --- | --- |
| `app_meta` | Small key/value application metadata, currently including the seed version. |
| `departments` | Department name, slug, description, and UI color. Referenced by users, projects, and tasks. |
| `users` | Identity, salted password hash, role, department, profile, availability, active state, and last-seen time. |
| `sessions` | Hashed session identifier, owning user, expiry, creation time, and last-seen time. Deleted with its user. |
| `user_preferences` | One preference record per user for theme, density, email/desktop notification toggles, and daily digest. Deleted with its user. |
| `organization_settings` | Workspace-level JSON settings with the user and time of the most recent update. |
| `projects` | Project key, status, health, owner, department, schedule, progress, and creator. |
| `tasks` | Title, description, priority, owner, department, project, lifecycle status, deadline, planned date, estimate, creator, completion time, block reason, and archive time. |
| `task_comments` | Task discussion with author and timestamps. Deleted with its task. |
| `activity_events` | User-facing operational activity with actor, subject, message, metadata, and timestamp. Database triggers make rows append-only. |
| `audit_logs` | Security/administrative history with actor, action, entity, before/after JSON, IP address, and timestamp. Database triggers make rows append-only. |
| `notifications` | Per-user notification text, optional target, read time, and creation time. |
| `calendar_events` | Meetings, deadlines, reviews, company events, and focus time, with timing, location, URL, project, organizer, and notes. |
| `event_attendees` | Many-to-many event attendance with Pending, Accepted, or Declined response. |
| `daily_updates` | One update per user and date covering yesterday, today, tomorrow, and blockers. |
| `reports` | Daily, weekly, or monthly report snapshot, summary, metrics JSON, generation source, optional provider error, author, and timestamp. |

### Enumerated states

- Task priority: `Low`, `Medium`, `High`, `Urgent`
- Task status: `Todo`, `In Progress`, `Review`, `Completed`, `Blocked`, `Cancelled`, `Archived`
- Project status: `Planned`, `Active`, `On Hold`, `Completed`, `Cancelled`, `Archived`
- Project health: `On Track`, `At Risk`, `Off Track`
- Availability: `Available`, `Busy`, `In Meeting`, `Offline`, `Blocked`
- Calendar type: `Meeting`, `Deadline`, `Review`, `Company`, `Focus`
- Report period: `daily`, `weekly`, `monthly`

### Integrity and indexes

SQLite checks constrain lifecycle values, non-negative estimates, project progress, and boolean fields. Unique indexes are implicit for user email, department name/slug, and project key. Explicit indexes support task owner/status, task department, task project, deadlines, chronological feeds, unread notifications, calendar start time, and report periods.

Activity and audit rows cannot be updated or deleted through ordinary SQL because immutable-table triggers abort those operations. This prevents accidental edits; it is not a substitute for protecting the database file and its backups from operating-system administrators.

## REST design

The API is same-origin and JSON-first. Successful reads return JSON, successful mutations return the changed resource or a refreshed result, and downloads set a content disposition. Authentication uses the session cookie rather than bearer tokens in browser storage.

The route surface is grouped around:

- session and authentication
- application bootstrap data
- tasks, statuses, and comments
- people, profiles, presence, and departments
- projects
- search
- notifications
- calendar
- reports and exports
- backups
- live events

Mutation handlers are expected to validate input, apply RBAC, use transactions where a business change spans several records, and write appropriate activity/audit records.

### Exact endpoint inventory

All routes below are implemented. `:id` values are URL-encoded resource identifiers. Except for health, login, logout, and static assets, routes require an authenticated session.

| Area | Endpoints |
| --- | --- |
| Health and session | `GET /api/health`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/session`, `GET /api/bootstrap` |
| Dashboard and activity | `GET /api/dashboard`, `GET /api/activity`, `GET /api/events` (SSE) |
| Search | `GET /api/search?q=…` |
| Tasks | `GET/POST /api/tasks`, `GET/PATCH/DELETE /api/tasks/:id`, `POST /api/tasks/:id/status`, `GET/POST /api/tasks/:id/comments` |
| People and preferences | `GET /api/users`, `POST /api/users/invite`, `GET/PATCH /api/users/:id`, `PATCH /api/me`, `POST /api/presence`, `PATCH /api/me/preferences` |
| Departments | `GET/POST /api/departments`, `GET/PATCH/DELETE /api/departments/:id` |
| Projects | `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id` |
| Calendar | `GET/POST /api/calendar`, `GET/PATCH/DELETE /api/calendar/events/:id` |
| Notifications | `GET /api/notifications`, `PATCH /api/notifications/:id`, `PATCH /api/notifications/read-all` |
| Daily updates | `GET/POST /api/daily-updates`, `GET/PUT/PATCH /api/daily-updates/:date` |
| Reports | `GET /api/reports`, `POST /api/reports/generate`, `GET /api/reports/:id`, `GET /api/reports/:id/export` |
| Administration | `GET/POST /api/backups`, `GET /api/backups/export`, `GET /api/backups/:id/download`, `GET /api/audit`, `GET/PATCH /api/settings` |

The browser-specific write shapes, field conventions, and live-event names are recorded in [`public/API-CONTRACT.md`](../public/API-CONTRACT.md).

## Live updates with SSE

SSE provides one-way server-to-browser update signals over ordinary HTTP. It is sufficient for dashboard, task, presence, notification, report, project, and team refreshes because browser writes continue to use REST.

Operational implications:

- The reverse proxy must disable response buffering for the event stream and allow long-lived connections.
- The browser should reconnect after a network interruption; SSE clients provide automatic reconnect behavior.
- The stream is a freshness signal, not the database of record. After a relevant event, the browser can fetch authoritative state.
- The current in-process broadcaster is single-instance. Multi-instance deployment requires a shared pub/sub layer and an event replay strategy.

## Report generation and optional OpenAI use

Report metrics and a deterministic narrative can be generated from SQLite without external services. This is the complete offline path.

When `OPENAI_API_KEY` is configured, the server may request a model-written narrative using the same computed metrics. `OPENAI_MODEL` selects the model and `OPENAI_BASE_URL` can point at a compatible endpoint. A missing key does not disable reports. Provider failure must not discard the deterministic result; the report records its source and can retain a provider error for diagnosis.

The optional provider call sends report context outside the local deployment. Operators must approve that data flow, select an appropriate account and retention policy, and provide network egress. No OpenAI credentials or network access are required for the rest of Sapphire OS.

## Scaling path

The first scaling boundary is operational rather than syntactic:

1. Keep a single Node process and move the database and backup directories to a durable volume.
2. Add process supervision, TLS termination, monitoring, rate limiting, and off-host backups.
3. If write concurrency or availability requires multiple application instances, migrate SQLite to a managed relational database and move SSE fan-out to shared pub/sub.
4. Add object storage only when the product gains real file uploads; the current brand asset and report downloads do not require it.

The MVP intentionally does not implement Redis, WebSockets, Prisma, PostgreSQL, a background-job service, or a frontend framework.
