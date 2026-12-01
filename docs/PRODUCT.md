# Product scope and screen behavior

## Product promise

Sapphire OS is Sapphire Lead’s daily company workspace. Its job is to answer, in under a minute:

- What is everyone working on?
- What finished today?
- What is blocked or overdue?
- What should happen next?
- Which department or project needs attention?

It is intentionally smaller than a general project-management suite. The MVP centers the company’s daily operating rhythm rather than trying to replace chat, document storage, finance, HR, or CRM systems.

## Implemented MVP boundary

The implemented product surface covers:

- local account authentication and role-based access;
- leader and individual-contributor overview experiences;
- task creation, assignment, editing, status transitions, blocking, completion, archiving, comments, priorities, estimates, planning dates, and deadlines;
- people, departments, projects, presence, current focus, workload, and delivery health;
- a company activity feed, notifications, and live browser refresh signals;
- monthly calendar browsing for tasks and stored events;
- workspace-wide search across people, tasks, departments, projects, and comments;
- on-demand daily, weekly, and monthly operational reports with CSV export;
- profile/preferences, role administration, audit visibility, and SQLite backup controls according to RBAC;
- API/database support for structured daily updates covering yesterday, today, tomorrow, and blockers.

The primary employee UI expresses the four-action rhythm—Today, Completed, Blocked, and Tomorrow—through tasks. A dedicated long-form daily-update editor is not a separate navigation screen in this MVP.

## Navigation and screen behavior

### Sign in

The sign-in screen pairs the Sapphire Lead brand asset with a focused email/password form. Password visibility can be toggled. While submitting, the button is disabled and shows progress. Invalid credentials remain on the form with an error; a server/network failure explains that the workspace could not be reached.

Sessions are stored in an HTTP-only cookie. Password recovery email is not an implemented service; account recovery currently requires an authorized operator/administrator.

### Overview

Overview changes by access level.

Leaders see a company pulse:

- online and working headcount;
- blocked, completed-today, and overdue work;
- overall task distribution and completion;
- blockers and overdue work requiring action;
- recent company activity;
- department health;
- the latest operating brief and, when permitted, a report-generation action.

Individual contributors see a personal daily workspace:

- current focus and today’s progress;
- Today, Completed, Blocked, and Tomorrow cards;
- today’s task list;
- presence control;
- recent team activity.

Metric and daily cards link to the corresponding filtered detail view rather than acting as decorative statistics.

### My Tasks

The task screen is organized around Today, Completed, Blocked, and Tomorrow tabs. A task search narrows the visible list. Managers can switch between their own tasks and company work; contributors remain scoped to their own list.

Opening a task reveals a side drawer with status, priority, owner, deadline, estimate, department, project, description, blocker reason, comments, creator, and permitted actions. From that drawer an authorized user can edit, complete, reopen, block, resume, archive, comment, or copy a deep link.

The task form captures a clear title, optional description, owner, priority, planned date, deadline, department, project, lifecycle status, and estimate. Assignment choices and edit controls follow server permissions. Blocking requires a reason so the team knows what help is needed.

### People

People is a searchable company directory. Cards show identity, role, department, presence, current focus, today’s progress, and workload. A person detail page shows current focus, active/completed/blocked work, weekly progress, and assigned tasks. Managers can start an assignment already scoped to that person.

People administration appears only to allowed roles. The MVP can create/manage local accounts, but it does not send real invitation or password-reset email.

### Departments

The department index shows member count, active/blocked work, completion, and a derived health state. Search filters by department name.

A department detail page shows its lead, delivery health, members, and work needing attention. Authorized users can create a department and start a task already associated with it. Department deletion is rejected while active users remain assigned.

### Projects

The project index is a lightweight outcome view: owner, department, due date, progress, task completion, and health. Search filters the project cards, and authorized managers can create projects.

A project detail page summarizes progress, active/review/completed/blocked task counts, owner, deadline, health, and associated work. Authorized users can edit the project or add a task in project context.

### Calendar

Calendar presents a month grid and an upcoming agenda. Previous/next month controls change the visible window. Task deadlines and stored calendar events appear on their dates. Selecting a task opens the task drawer; selecting a calendar event opens its details.

Any signed-in employee can schedule a meeting, review, deadline, company event, or focus block from the calendar. The form captures date/time, project, location, validated meeting URL, description, and attendees; the organizer is included automatically and invitees receive in-app notifications. Event editing and deletion remain available through the permission-checked API for future scheduling surfaces.

### Reports

Reports has Daily, Weekly, and Monthly tabs. Users with report permission can generate an on-demand report. While generation is running, the action is disabled and shows progress.

Each saved report has a factual summary and metrics derived from recorded tasks, blockers, deadlines, updates, departments, contributors, and project health. Reports can be opened as a retained detail view, copied as text, or exported as CSV. Without OpenAI configuration, the deterministic local summary is the final report. With configuration, model-written prose may replace the narrative while the same calculated metrics remain authoritative.

Reports are on demand. Scheduled generation, email delivery, meeting transcription, and automatic meeting notes are not implemented.

### Settings

Settings exposes only tabs the signed-in user is allowed to see:

- **Profile & presence:** edit personal profile fields and current availability.
- **Notifications:** retain notification/digest preferences. Email and closed-browser push delivery require external services and are not implemented.
- **Workspace & roles:** authorized administrators manage local users, roles, departments, and projects.
- **Data & backups:** Founder-only access to application backup controls and download status. Google Drive is shown as not connected and has no hidden synchronization behavior.
- **Audit log:** executive read-only history of important authentication, data, and administrative actions.

### Global search

The top-bar search opens a command-style palette. It searches people, tasks, departments, projects, and task comments. Results link to the relevant screen or task. Empty query, loading, no-result, and request-failure states are distinct. The keyboard shortcut is displayed in the top bar; clicking the search control is always available.

### Notifications

The notification drawer groups recent items by recency, distinguishes unread entries, and supports marking one or all as read. Where a notification has a target, selecting it opens the corresponding task or entity.

### Live state

After sign-in, the browser opens an authenticated SSE connection. The top bar distinguishes Connecting, Live, and Reconnecting states. Task, notification, activity, presence, project, and user events can refresh or merge visible state; SQLite remains authoritative.

## Interaction and state contract

### Loading

- Session lookup uses a branded boot state.
- Workspace loading uses a structural skeleton rather than an empty dashboard flash.
- Long-running buttons show a spinner/verb change and are disabled against duplicate submission.
- Search has an explicit loading presentation.

### Empty states

Every main collection has a contextual empty state. When the user has creation permission, that state offers the relevant action. Filtered emptiness suggests clearing or changing the search rather than implying the company has no data.

### Errors and permissions

- Authentication errors stay in the sign-in context.
- A failed initial workspace load has retry and sign-out actions.
- Recoverable refresh/mutation errors use an inline banner or toast without discarding the visible workspace.
- A forbidden workspace has a dedicated access-restricted state.
- Missing deep links show an entity-specific not-found state with a safe route back.
- Hidden controls improve clarity, but the server enforces every permission independently.

### Feedback and destructive behavior

Successful mutations update visible state and show concise feedback. Blocking requires context. Archive/delete actions are represented as lifecycle actions; audit/activity history remains append-only. The UI must not claim that email, Drive upload, or another external side effect happened when that service is not configured.

## Responsive and accessibility behavior

- Desktop uses persistent sidebar navigation; smaller screens use a drawer and bottom navigation with a central create action.
- Content cards and tables collapse into touch-friendly layouts without removing core actions.
- The document includes a skip link, semantic navigation/main regions, labeled controls, status text in addition to color, visible focus treatment, and dialog semantics for drawers/modals.
- Forms use associated labels, native inputs, and inline error feedback. Icon-only buttons have accessible names.
- Reduced capability does not block the core flow: search remains clickable, reports work without AI, and server data remains usable if the live stream reconnects.

## Explicitly out of scope

The current MVP does not include:

- payroll, leave balances, compensation, or HR case management;
- CRM, sales pipeline, invoicing, billing, or finance dashboards;
- chat, file uploads, or automatic cloud-drive sync;
- time tracking, screenshots, surveillance, or productivity scoring based on time online;
- OKRs beyond the lightweight project/task model;
- client portals;
- direct Fathom OAuth/webhook ingestion, meeting recording, or transcription (Fathom output can be captured as structured meeting intelligence);
- scheduled workers for report/digest generation or email delivery;
- SSO, SCIM, MFA, self-service password reset, or multi-tenant workspaces;
- native mobile/desktop applications or voice commands.

These boundaries keep the daily loop fast and make external-service requirements visible instead of simulating integrations.
