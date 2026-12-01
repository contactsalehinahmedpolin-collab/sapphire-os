# Security model

## Scope and trust model

Sapphire OS is a single-company internal application. It assumes:

- one trusted Sapphire Lead workspace, not multiple isolated customer tenants;
- a trusted operating-system account around the Node process and database files;
- HTTPS and safe forwarding headers supplied by a production reverse proxy;
- explicit approval before operational data is sent to an optional AI provider.

Application authorization protects one signed-in user from another. It cannot protect data from an administrator who can read or replace the SQLite file, application code, process environment, or backups.

## Implemented controls

### Identity and sessions

- Passwords use a random 16-byte salt and scrypt (`N=16384`, `r=8`, `p=1`) to derive a 64-byte hash.
- Password comparison uses constant-time comparison.
- Session tokens use 32 cryptographically random bytes and are stored in the browser as an `HttpOnly`, `SameSite=Lax` cookie.
- Only a SHA-256 digest of each session token is stored in SQLite.
- Sessions expire after seven days by default and are rejected for inactive users.
- `NODE_ENV=production` adds the `Secure` attribute to the cookie. Production must use HTTPS.

### Authorization

- Protected operations resolve the current server-side session and enforce RBAC in the server.
- Founder, executive, people-admin, manager, and task-level rules are centralized rather than inferred only by the UI.
- Task management considers ownership, creator, executive authority, and department scope.

See [Roles and access control](RBAC.md) for the current matrix.

### Request and browser defenses

- JSON bodies are size limited to 1 MiB by default and must be JSON objects.
- Field validators constrain strings, dates, date-times, enumerations, and integers before persistence.
- Mutating requests with an `Origin` header are rejected when the origin does not match the request host.
- Static file resolution is constrained to the configured public directory.
- Responses set content-type sniffing, framing, referrer, browser-permission, cross-origin resource, and Content Security Policy headers.
- The CSP limits scripts and connections to the same origin and blocks plugins, framing, and foreign form targets. Inline styles remain permitted for the current UI implementation.
- An in-memory request limiter is available to protect sensitive routes. It is process-local and is not a substitute for proxy-level controls.

### Database controls

- SQL statements use bound parameters for application values.
- SQLite foreign keys and check constraints enforce important relationships and lifecycle values.
- Multi-record business changes can run inside immediate transactions.
- Activity and audit tables have triggers that reject updates and deletions.
- Audit entries can include the originating IP address and before/after snapshots.

### Optional OpenAI integration

- No API key is required for core operation or report generation.
- Without a key, reports use a local deterministic summary.
- With a key, report metrics are sent to the configured Responses API endpoint for narrative generation.
- A provider timeout or error falls back to the local summary and records a bounded provider error.
- API credentials remain server-side and must never be added to browser code or committed files.

## Production controls supplied outside this repository

These are operational prerequisites, not features automated by the current repository:

1. TLS certificates and HTTPS termination at a reverse proxy or managed ingress.
2. HSTS at the TLS edge after HTTPS is verified across the intended hostname.
3. Proxy-level rate limits, request timeouts, connection limits, and header sanitation.
4. A process supervisor with a dedicated, non-root operating-system user.
5. Encrypted persistent storage and encrypted off-host backups where required by policy.
6. Centralized application/proxy logs, alerting, uptime monitoring, and disk-capacity monitoring.
7. Firewall policy that exposes only the reverse proxy; the Node listener should remain private.
8. A secret manager or protected environment-file mechanism for `OPENAI_API_KEY`.
9. Documented retention, access review, incident response, and backup-restore testing.

The reverse proxy must overwrite, rather than append untrusted values to, forwarding headers used for client attribution. Do not expose the Node listener directly while trusting arbitrary `X-Forwarded-For` input.

## Before exposing an instance

- Replace every seeded account password and deactivate seed users that are not needed.
- Confirm `NODE_ENV=production`; otherwise session cookies are not marked `Secure`.
- Bind the Node server to a private interface and put HTTPS in front of it.
- Restrict read/write permissions on the database, WAL files, backup directory, and environment file to the service account.
- Configure and test both application-level and off-host backups.
- Test authorization with a contributor, manager, people admin, executive, and Founder account.
- Decide whether OpenAI report enrichment is allowed. Leave `OPENAI_API_KEY` unset when it is not.
- Verify CSP, rate limits, body limits, proxy timeouts, SSE behavior, logs, alerts, and disk monitoring in the deployed environment.

## Known limitations

The MVP does not currently provide:

- multi-factor authentication, SSO, SCIM, or password-reset email;
- tenant isolation;
- distributed sessions or distributed rate limiting;
- database or backup encryption implemented by the application;
- automated key rotation or external secret management;
- a managed security-event pipeline;
- dependency scanning for frontend/backend libraries, because the runtime has no third-party packages;
- a formal data-retention or legal-hold engine.

Those limitations are acceptable for local evaluation. They must be assessed against company policy before production use.

## Reporting a security issue

This repository does not configure an external security mailbox or ticket system. Sapphire Lead should designate an internal owner before deployment. Until then, do not include sensitive vulnerability details in task comments or general activity feeds.
