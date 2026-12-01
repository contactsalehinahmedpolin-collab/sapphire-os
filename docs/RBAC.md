# Roles and access control

Sapphire OS uses server-side role-based access control (RBAC). The browser may hide actions a user cannot perform, but the server remains the authority for every protected operation.

## Roles

The current role vocabulary is:

- Founder
- CEO
- COO
- HR
- Operations Manager
- CTO
- Project Manager
- Developer
- Designer
- Editor
- Content Writer
- Sales
- Marketing
- Client Success
- Intern

Founder, CEO, and COO are executive roles. Operations Manager, CTO, and Project Manager join those roles in the manager group. Founder, CEO, COO, and HR are people administrators.

## Permission matrix

This matrix describes the named permissions enforced by the server authorization module. “Own task” rules are covered separately below.

| Capability | Founder | CEO / COO | HR | Operations Manager | CTO / Project Manager | Contributor roles |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Read audit history | Yes | Yes | No | No | No | No |
| Create and manage backups | Yes | No | No | No | No | No |
| Manage departments | Yes | Yes | Yes | Yes | No | No |
| Manage projects | Yes | Yes | No | Yes | Yes | No |
| Generate reports | Yes | Yes | Yes | Yes | Yes | No |
| Assign tasks to other users | Yes | Yes | No | Yes | Yes | No |
| Manage users | Yes | Yes | Yes | No | No | No |

“Contributor roles” means Developer, Designer, Editor, Content Writer, Sales, Marketing, Client Success, and Intern. A contributor can still manage a task they own or created.

## Task-level policy

A user can manage a task when at least one of these rules is true:

1. The user is an executive.
2. The user owns the task.
3. The user created the task.
4. The user is a manager and the task is in the manager’s department.

For the fourth rule, an unassigned user department or unassigned task department is treated as in scope. Assign departments consistently if strict departmental isolation is required.

Task assignment is narrower than task management. Assigning work to another person requires the `task:assign` permission shown in the matrix.

## Authentication boundary

- Passwords are stored as salted scrypt hashes. Plaintext passwords are not stored.
- Session credentials are generated from cryptographically secure random bytes. Only a SHA-256 digest of the session token is stored in SQLite.
- Sessions expire after seven days by default. `SESSION_TTL_HOURS` can change that duration.
- Inactive users cannot authenticate through an existing session.
- Logging out deletes the server-side session.
- Production mode marks the session cookie `Secure`; HTTPS must be terminated by the deployment’s reverse proxy.

## Administrative expectations

- Demo accounts are for local evaluation. Replace their passwords before exposing an instance to any untrusted network.
- Give Founder access to as few people as operationally possible; it includes every named permission and backup access.
- Role changes should be treated as security-sensitive events and reviewed in the audit history.
- Deactivating a user prevents their stored session from resolving to an authenticated user. Operators should also revoke sessions when changing access in a security incident.

## Out of scope

The MVP does not provide SSO, SCIM, an external identity provider, password-reset email, multi-factor authentication, or tenant-to-tenant isolation. Those require additional services and a broader identity architecture.
