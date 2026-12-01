# Sapphire OS

Sapphire OS is Sapphire Lead’s internal company operating system: one workspace for daily priorities, task progress, blockers, people, departments, projects, calendar events, operational reports, and the company activity pulse.

The MVP is a dependency-free Node.js 24 application backed by SQLite. It runs locally without package downloads, cloud credentials, or internet access.

## Start locally

Requirements: Node.js 24 or newer and a current browser.

```bash
cd "./sapphire-os"
npm start
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173).

Use one of these seeded perspectives:

| Perspective | Email | Password |
| --- | --- | --- |
| Founder | `founder@sapphirelead.com` | `Sapphire2026!` |
| Project manager | `mahfouz@sapphirelead.com` | `Sapphire2026!` |
| Team member | `member@sapphirelead.com` | `Sapphire2026!` |

The shared password is for local evaluation only. Change seeded credentials before any network deployment.

## What is in the MVP

- Cookie-based authentication and server-enforced RBAC
- Executive and individual-contributor dashboard experiences
- Task planning, ownership, lifecycle status, blockers, comments, and deadlines
- People, department, and project visibility
- Calendar events and attendees
- Search, notifications, live activity, and Server-Sent Events updates
- Daily updates for yesterday, today, tomorrow, and blockers
- Daily, weekly, and monthly operational reports
- Founder command center for client health, attendance, KPIs, meeting intelligence, SOPs, policies, and decisions
- Deterministic offline report narratives with optional OpenAI enrichment
- Profile/preferences, audit history, and Founder-controlled SQLite backups
- Responsive dark-first interface with loading, empty, error, and permission states

See [Product scope and behavior](docs/PRODUCT.md) for the exact MVP boundaries.

## Daily operating rhythm

1. Schedule every internal and client meeting in Calendar and include the required attendees.
2. Let Fathom join Google Meet. Afterward, open **Command Center → Meeting intelligence** and capture the summary, decisions, risks, owner-labelled action items, and recording link.
3. Open **Command Center → Attendance** and record Present, Late, Absent, or Excused for every required attendee.
4. Convert every action item into a task with one owner and one deadline.
5. Review client health and next milestones; any account below 70 needs a named recovery action.
6. Check the KPI scorecard and generate the Daily report. Escalate blocked, overdue, at-risk, and founder-decision items.

Every Friday, generate the Weekly report, review client health and KPI gaps, and assign recovery actions. At month end, generate the Monthly report, complete attendance/performance reviews, verify a backup, and create the new KPI period.

## Commands

```bash
npm start       # Run the server
npm run dev     # Run with Node watch mode
npm run check   # Syntax-check the server and browser entrypoint
npm test        # Run the native Node test suite serially
```

There is no compile step and no required `npm install`: the application uses Node and browser built-ins only.

## Configuration

Defaults work without an environment file. The server listens on `127.0.0.1:4173`, stores data at `data/sapphire-os.sqlite`, and stores backups under `data/backups/`.

To apply `.env` with Node’s native loader:

```bash
node --env-file=.env src/server.mjs
```

Important variables:

- `HOST`, `PORT`, and `NODE_ENV`
- `SAPPHIRE_DB_PATH` and `SAPPHIRE_BACKUP_DIR`
- `SESSION_TTL_HOURS` and `BODY_LIMIT_BYTES`
- `OPENAI_API_KEY`, `OPENAI_MODEL`, and `OPENAI_BASE_URL`

`OPENAI_API_KEY` is optional. Without it, report metrics and narratives are generated locally and remain fully functional.

See [Operations](docs/OPERATIONS.md) for every supported variable, demo accounts, backup/restore, and deployment requirements.

## Data and backups

SQLite is the source of truth and runs in WAL mode. A new database receives seeded demo departments, users, projects, tasks, updates, calendar data, activity, and preferences. Existing data is not reset on restart.

Application backups use SQLite’s online backup API and produce standalone `.sqlite` files. Same-volume snapshots are not disaster recovery; production operators must copy verified backups to an encrypted off-host destination and rehearse restores.

## Optional OpenAI reports

When a server-side API key is configured, Sapphire OS can send computed report context to the OpenAI Responses API for a model-written narrative. The default configured model is `gpt-5.6-luna`. Provider errors and timeouts fall back to the local deterministic summary.

Report context can include employee, task, blocker, department, and project information. Do not enable the integration until Sapphire Lead approves that external data flow.

## Project structure

```text
sapphire-os/
  public/       Browser application and brand asset
  src/          Node server, API, auth, SQLite, reports, events, and backups
  test/         Native Node integration/unit tests
  docs/         Product, architecture, access, security, and operations guides
  data/         Runtime database and backups; generated data is ignored by Git
```

## Documentation

- [Product scope and screen behavior](docs/PRODUCT.md)
- [Architecture, schema, REST/SSE design, and scaling](docs/ARCHITECTURE.md)
- [Roles and access-control matrix](docs/RBAC.md)
- [Security model and production controls](docs/SECURITY.md)
- [Local operation, AI configuration, backup/restore, and deployment](docs/OPERATIONS.md)
- [Complete backend access and administrator setup](docs/BACKEND-ACCESS.md)

## Production boundary

The repository supplies the application, not production infrastructure. A deployed instance needs Node 24, a single supervised application process, a persistent writable volume, an HTTPS reverse proxy configured for SSE, filesystem protection, monitoring, and off-host backups. SSO/MFA, email delivery, Google Drive synchronization, distributed rate limiting, and multi-instance database/event infrastructure are not included.
