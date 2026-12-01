# Running and operating Sapphire OS

## Local quick start

### Prerequisites

- Node.js 24 or newer
- A current browser with JavaScript and cookie support
- A writable `data` directory

Sapphire OS has no third-party runtime packages and no build step. An internet connection is not required.

```bash
cd "./sapphire-os"
npm start
```

Open `http://127.0.0.1:4173` in the browser. Stop the process with `Ctrl+C`.

For development with automatic restart:

```bash
npm run dev
```

Run the syntax checks and test suite before handing off a change:

```bash
npm run check
npm test
```

## Demo credentials

The first startup of a new database seeds a demonstration workspace. Every seeded account initially uses this password:

```text
Sapphire2026!
```

Recommended accounts for evaluation:

| Perspective | Email | Role |
| --- | --- | --- |
| Full company administration | `founder@sapphirelead.com` | Founder |
| Manager workflow | `mahfouz@sapphirelead.com` | Project Manager |
| Individual contributor workflow | `member@sapphirelead.com` | Developer |

Additional seeded accounts are available for CEO, COO, CTO, HR, design, marketing, sales, client success, and intern roles:

| Email | Role |
| --- | --- |
| `nabil@sapphirelead.com` | CEO |
| `farah@sapphirelead.com` | COO |
| `tarek@sapphirelead.com` | CTO |
| `nadia@sapphirelead.com` | HR |
| `maya@sapphirelead.com` | Designer |
| `sadia@sapphirelead.com` | Marketing |
| `omar@sapphirelead.com` | Sales |
| `lina@sapphirelead.com` | Client Success |
| `intern@sapphirelead.com` | Intern |

Seeding happens only when the database has no seed-version marker. Restarting the application does not reset existing data.

> The shared seed password is intentionally convenient for local evaluation and is not suitable for production. Replace passwords and deactivate unused seed accounts before exposing an instance.

## Configuration

The app reads configuration from the process environment. It does not need an environment file for the defaults above. To use a local `.env`, copy `.env.example`, update it, and start Node with its native environment-file option:

```bash
node --env-file=.env src/server.mjs
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | Set to `production` behind HTTPS so session cookies receive the `Secure` attribute. |
| `HOST` | `127.0.0.1` | Listener address. Keep this private behind a reverse proxy in production. |
| `PORT` | `4173` | Listener port. |
| `SAPPHIRE_DB_PATH` | `./data/sapphire-os.sqlite` | SQLite database path, resolved to an absolute path at startup. |
| `SAPPHIRE_BACKUP_DIR` | `./data/backups` | Directory for application-created SQLite backups. |
| `SAPPHIRE_PUBLIC_DIR` | `./public` | Static browser-application directory. |
| `SESSION_TTL_HOURS` | `168` | Server session duration in hours. |
| `BODY_LIMIT_BYTES` | `1048576` | Maximum JSON request body size. |
| `OPENAI_API_KEY` | unset | Enables optional model-written report narratives. |
| `OPENAI_MODEL` | `gpt-5.6-luna` | Responses API model used when a key is present. |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Responses API base URL. |

Relative database, backup, and public paths are resolved from the process working context/configuration. Prefer absolute paths in a service definition so deploys do not accidentally create a second database.

## Offline reports and optional OpenAI configuration

Reports are fully functional offline. The server calculates task, completion, blocker, overdue, daily-update, department, contributor, and project-risk metrics from SQLite, then writes a deterministic operational narrative.

To enable an optional model-written narrative:

```bash
export OPENAI_API_KEY="your-server-side-key"
export OPENAI_MODEL="gpt-5.6-luna"
npm start
```

The provider request uses the Responses API and times out after 20 seconds. A missing key, network failure, provider error, or unusable response falls back to the deterministic narrative; the report is still saved.

The model receives the computed report metrics. These can include department names, contributor names/titles, task titles and blocker reasons, owner names, and at-risk project names. Treat this as an external data transfer. Obtain company approval, choose an appropriate provider retention policy, and confirm network egress before enabling it.

Core authentication, tasks, dashboards, search, calendar, activity, notifications, backups, and deterministic reports make no OpenAI request.

## Data files

By default, runtime data lives under `data/`:

```text
data/
  sapphire-os.sqlite
  sapphire-os.sqlite-wal       # may exist while the app is running
  sapphire-os.sqlite-shm       # may exist while the app is running
  backups/
    sapphire-os-YYYY-MM.sqlite
```

SQLite is opened in WAL mode. The database, WAL, and shared-memory files are an operational set while the server is running. Do not copy only the main live database with a generic filesystem command and assume it is consistent.

## Backups

The application backup subsystem uses Node’s online SQLite backup API, which produces a consistent standalone SQLite file while the application remains available. Backup names are restricted to:

```text
sapphire-os-YYYY-MM.sqlite
sapphire-os-YYYY-MM-optional-suffix.sqlite
```

The monthly name is stable. Creating the same month again without a force option returns the existing snapshot rather than overwriting it. The backup manager can list backups and stream a selected file as a download. Backup administration is restricted to the Founder role.

An application backup stored beside the primary database protects against some operator errors; it does not protect against disk loss, volume deletion, ransomware, or host compromise. Copy verified backups to encrypted off-host storage on an operational schedule. Google Drive synchronization is not implemented in this repository; if the company chooses Drive, configure and monitor that transfer outside Sapphire OS.

The application does not currently implement backup retention or off-host replication. Operators must define both.

### Backup verification

Periodically download or copy a backup to an isolated location and run:

```bash
sqlite3 /path/to/sapphire-os-YYYY-MM.sqlite "PRAGMA integrity_check;"
```

The expected result is `ok`. Verification is incomplete until a restore rehearsal also succeeds.

## Restore procedure

Restore is an operator action; there is no in-app restore button. Schedule downtime and use this sequence:

1. Identify the configured `SAPPHIRE_DB_PATH` and the exact backup to restore.
2. Verify the selected backup with `PRAGMA integrity_check`.
3. Stop the Node process and confirm it is no longer accepting requests.
4. Move the current database plus any matching `-wal` and `-shm` files into a dated quarantine directory. Do not delete them yet.
5. Copy the verified backup to the exact configured database path. Do not place the old WAL or SHM file beside the restored database.
6. Give the service account read/write access to the restored file and its directory.
7. Start one Node process. Startup will apply idempotent schema creation and purge expired sessions.
8. Sign in, verify key task/project/report records, create a harmless test record if appropriate, and inspect logs.
9. Keep the quarantined database until business owners approve the restore. Remove it later under the company’s retention policy.

Restore to a staging copy first whenever the incident permits. Restoring a database rolls back all records created after that snapshot, including users, task changes, sessions, activity, audit records, and reports.

## Production deployment path

### Operational steps — not automated by this repository

The repository does not include a container image, infrastructure-as-code, reverse-proxy installer, certificate automation, process-supervisor unit, monitoring integration, or off-host backup job. A production operator must provide them.

1. Provision a supported host with Node.js 24, a dedicated non-root service account, and a current TLS-capable reverse proxy.
2. Place application code on an immutable or release-versioned path.
3. Mount a persistent volume for `SAPPHIRE_DB_PATH` and `SAPPHIRE_BACKUP_DIR`; do not keep operational data only in an ephemeral release directory.
4. Set absolute paths and production environment variables in the platform secret/configuration system.
5. Set `NODE_ENV=production`, bind Sapphire OS to `127.0.0.1` or another private interface, and start exactly one application process with `node src/server.mjs`.
6. Supervise that process with the platform’s service manager and configure graceful stop/restart behavior.
7. Terminate HTTPS at the reverse proxy, sanitize forwarding headers, apply edge rate limits, and configure SSE as shown below.
8. Restrict filesystem permissions, configure encrypted off-host backups, and run a restore rehearsal.
9. Add uptime, error, latency, memory, disk, backup-age, and certificate-expiry monitoring.
10. Replace demo credentials and perform an RBAC smoke test before granting employee access.

Because SQLite and SSE state are local, run one application process per database. Do not set a multi-process cluster count or add replicas behind a load balancer without first moving persistence and event fan-out to shared services.

### Reverse-proxy shape

This Nginx fragment illustrates the required behavior. It is not a complete production configuration and does not provision certificates:

```nginx
location /api/events {
    proxy_pass http://127.0.0.1:4173;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 1h;
}

location / {
    proxy_pass http://127.0.0.1:4173;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

Add TLS, HSTS after HTTPS validation, request/connection limits, access/error logs, and organization-specific policies at the edge. Preserve the original `Host` because same-origin mutation checks compare it with the browser `Origin`.

## External prerequisites and integrations

| Capability | External prerequisite |
| --- | --- |
| Public production access | DNS, TLS certificate, reverse proxy/ingress, firewall rules |
| Reliable service lifecycle | Process supervisor or managed application service |
| Durable persistence | Persistent writable filesystem/volume |
| Disaster recovery | Encrypted off-host backup destination, transfer job, retention policy, restore rehearsals |
| Monitoring | External logs, uptime checks, alerting, and disk/certificate monitoring |
| AI-written report prose | OpenAI API account, valid key/model access, approved data policy, network egress |
| Email delivery | Not implemented; requires an email provider and delivery worker before preference toggles can send mail |
| Desktop push while the app is closed | Not implemented; requires service-worker/push infrastructure |
| Google Drive backup sync | Not implemented; requires an approved external transfer mechanism and monitoring |
| SSO, MFA, password reset | Not implemented; requires an identity/email architecture |

## Release smoke test

After deployment or restore:

1. Confirm the sign-in screen loads over HTTPS with no browser security errors.
2. Sign in with a controlled non-Founder account and confirm its restricted navigation/actions.
3. Load Overview, My Tasks, People, Departments, Projects, Calendar, Reports, and Settings.
4. Create or update a test task, observe the live connection indicator, and confirm another signed-in browser receives the change.
5. Generate an offline report with `OPENAI_API_KEY` unset.
6. As Founder, create/download a backup and verify it with `PRAGMA integrity_check`.
7. Confirm logs, alerts, disk metrics, and backup-age monitoring receive data.
8. Remove the test records under normal product controls and review the audit/activity trail.
