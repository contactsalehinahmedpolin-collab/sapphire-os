# Sapphire OS backend access and administrator setup

## Access map

Sapphire OS has three intentional administration surfaces:

| Surface | Use | Access |
| --- | --- | --- |
| Founder UI | Daily company administration, roles, audit history, reports, backups | Sign in as a Founder and open Settings or Command Center |
| Administrator CLI | Password rotation, account shutdown, database statistics, integrity checks, manual backups | Terminal access to the application host and database environment |
| SQLite database | Emergency investigation, controlled exports, restore work | Filesystem access to `SAPPHIRE_DB_PATH`; stop writes for invasive maintenance |

There is no hidden master account, default API token, or unauthenticated administrator endpoint. This is deliberate.

## Current local founder access

- URL: `http://127.0.0.1:4173`
- Email: `founder@sapphirelead.com`
- Initial local password: `Sapphire2026!`

Rotate the password before deployment:

```bash
cd "./sapphire-os"
npm run admin -- reset-password --email founder@sapphirelead.com --password 'REPLACE-WITH-A-UNIQUE-12+-CHARACTER-PASSWORD'
```

This revokes every existing Founder session. Do not store the real password in this repository, shell history, screenshots, or chat.

## Administrator commands

```bash
npm run admin -- users
npm run admin -- stats
npm run admin -- integrity
npm run admin -- backup --suffix pre-release
npm run admin -- set-active --email intern@sapphirelead.com --active false
```

Use a non-default database or backup directory by loading the production environment:

```bash
node --env-file=.env scripts/admin.mjs integrity
node --env-file=.env scripts/admin.mjs backup --suffix verified
```

Machine-readable output is available with `--json`.

## Direct database access

Default local database:

```text
./data/sapphire-os.sqlite
```

Read-only inspection examples:

```bash
sqlite3 -readonly data/sapphire-os.sqlite ".tables"
sqlite3 -readonly -header -column data/sapphire-os.sqlite "SELECT email,name,role,active FROM users ORDER BY name;"
sqlite3 -readonly -header -column data/sapphire-os.sqlite "SELECT name,status,health,monthly_revenue FROM clients ORDER BY health;"
```

Prefer the CLI or application API for writes because those paths enforce validation, revoke sessions correctly, and create audit records. Do not edit password hashes, foreign keys, or audit tables manually.

## Backend API access

The browser API uses the secure `sapphire_session` HTTP-only cookie. Authentication begins with `POST /api/auth/login`. Same-origin mutation protection applies; there is intentionally no permanent bearer token.

Primary backend surfaces:

- `/api/bootstrap`, `/api/dashboard`, `/api/activity`, `/api/events`
- `/api/tasks`, `/api/users`, `/api/departments`, `/api/projects`
- `/api/calendar`, `/api/daily-updates`, `/api/reports`
- `/api/operations`
- `/api/operations/clients`
- `/api/operations/attendance`
- `/api/operations/meetings`
- `/api/operations/knowledge`
- `/api/operations/kpis`
- `/api/backups`, `/api/audit`, `/api/settings`

See [API contract](../public/API-CONTRACT.md) for request conventions and error envelopes.

## Production environment

1. Copy `.env.production.example` to a secret-managed `.env` outside version control.
2. Replace all paths with absolute persistent-volume paths.
3. Run one Node process only.
4. Put the service behind HTTPS and a reverse proxy.
5. Rotate every seeded password and deactivate unused demo accounts.
6. Run `npm run verify` against the intended database before launch.
7. Create an application backup, copy it off-host, run an integrity check, and rehearse restore.
8. Test Founder, HR/Operations, manager, and contributor permissions separately.

Deployment templates are provided in `deploy/sapphire-os.service` and `deploy/nginx-sapphire-os.conf`. Replace their host, domain, paths, TLS settings, and service account values before installation.

## External account setup

Google Workspace, Google Calendar, Google Drive, and Fathom require company-owned administrator accounts and OAuth/webhook credentials. They cannot be safely activated from repository code alone.

Until those credentials are supplied:

- meetings are scheduled in Sapphire OS and Google Calendar separately;
- Fathom output is captured under **Command Center → Meeting intelligence**;
- backup downloads are copied to the approved encrypted Drive location by an operator;
- email and closed-browser push switches are preferences only and do not claim delivery.

When credentials are available, use a dedicated service account/integration owner, least-privilege scopes, a staging workspace, secret storage, webhook signature validation, retry/dead-letter handling, and an integration audit log. Never paste OAuth client secrets into browser code or commit them to `.env.example`.

## Final launch gate

The backend is ready for local/internal operation when all of these are true:

- `npm run verify` passes;
- Founder password is rotated;
- unused seed users are inactive;
- the production database and backup paths are persistent and protected;
- HTTPS and monitoring are active;
- an off-host backup passes integrity and restore testing;
- Sapphire Lead has approved any data sent to OpenAI, Google, or Fathom.
