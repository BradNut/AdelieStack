# API Glossary

## Authentication & Authorization

**Auth Core**
The part of the system that proves who a person is and what they may do: users, sessions, second factors, passkeys and roles. Better Auth owns it; see [ADR 0009](../../docs/adr/0009-better-auth-owns-the-auth-core.md).
_Avoid_: IAM, login system

**Authentication**
The process of verifying a user's identity through credentials (password, passkey, etc.).

**Authorization**
The process of determining what actions an authenticated user is allowed to perform.

**Session**
A temporary authentication state, stored in the `sessions` table through Better Auth's database adapter (not Valkey), that identifies an authenticated user.

**Replaced Session**
The session a browser was holding when it signed in again, whoever signs in. Signing in ends it, including when the sign-in stops at a Two-factor Challenge; the user's sessions on other devices are untouched.
_Avoid_: old session, previous session, stale session

**Sign-in Account**
One way a user can sign in, linked to that user: their password or a linked social provider. A user can have several and cannot unlink the last one. Passkeys are not Sign-in Accounts.
_Avoid_: account (alone), linked account, credential

**Password Account**
The Sign-in Account that holds the user's password. A user with two-factor enabled cannot unlink it. Better Auth calls it the `credential` account.
_Avoid_: credential account, email account

**Admin Password Set**
An administrator giving a user a new password directly, with no current password and no reset link; it creates the Password Account when the user has none. Like a completed password reset, it ends every Session the user held, impersonation sessions and the administrator's own (when setting their own) included.
_Avoid_: admin password reset, password override, forced password change

**TOTP (Time-based One-Time Password)**
A temporary password that changes every 30 seconds, used for multi-factor authentication.

**Second Factor**
An extra proof of identity asked after the password or a social provider sign-in on an account with two-factor enabled: a TOTP code, an emailed one-time code or a Recovery Code. Asking for it is the Two-factor Challenge (web glossary). An account _has a Second Factor_ when two-factor is enabled or a passkey is registered; admin capabilities need one (ADR 0014).
_Avoid_: MFA step, 2FA token

**Recovery Code**
A single-use code that replaces a Second Factor when the user has lost their authenticator. Better Auth's API calls these backup codes (`/two-factor/verify-backup-code`).
_Avoid_: Backup code (outside Better Auth paths), reset code

**Passkey**
A WebAuthn credential that uses public key cryptography for passwordless authentication.

**Captcha Provider**
The third-party service (Cloudflare Turnstile, Google reCAPTCHA, hCaptcha, CaptchaFox) that issues and verifies Captcha Tokens. Chosen per deployment through environment configuration; captcha is off unless enabled.

**Captcha Token**
The single-use proof a client obtains from the Captcha Provider's widget and submits with a protected request.

**MFA (Multi-Factor Authentication)**
Security mechanism requiring multiple forms of verification to authenticate.

**RBAC (Role-Based Access Control)**
Authorization model where permissions are assigned to roles, and roles to users.

**Role**
A named group of permissions assigned to a user: `admin`, `support` or `user` (`RoleName` in `@adelie/shared`). Better Auth's admin plugin stores it on `users.role`; `rolesOf` in `auth/roles.ts` is the only reader. More than one role per user is allowed only when `ALLOW_MULTIPLE_ROLES` is on.

**Permission**
An action on a resource (for example `user: ban`) that a role grants, defined by `ac` and `roles` in `auth/auth.permissions.ts`. Routes check permissions through Better Auth's `userHasPermission`, not role names. See [ADR 0002](../../docs/adr/0002-authorization-delegates-to-better-auth.md).

**Role Policy**
The rules for which roles a user may hold and how a stored role value becomes the roles a permission check uses: one role per user unless multiple roles are allowed, and the least-privileged role for anything empty or unknown. Applies when roles are written and when they are read.

**Provider Health**
Whether the most recent call to an external screening provider (the Captcha Provider, Have I Been Pwned) reached it: disabled, unknown (no call since start), available or unavailable. Tracked inside the API and never reported on a public endpoint; operators find an outage from the failure log entries.

**Security Event**
An account change the user is told about by email: password changed, Recovery Code used, Recovery Codes regenerated, and email address changed (sent to the old address). Sent from `auth/auth.mail.ts`: by the after-hook for a password change and Recovery Codes, by `onPasswordReset` for a completed reset, and by `afterEmailVerification` for an email change.
_Avoid_: Alert, notification

**Link Email**
An email carrying a link the user must follow to finish what they asked for: verify an address, confirm an email change or reset a password. Unlike a Security Event, losing one blocks the user.
_Avoid_: action email, transactional email

## Localisation

**Preferred Language**
The language an account holder chose for their account. It starts as the language they signed up in; they can change it, or clear it to follow each request. An account may have none (one an admin created, or one older than the preference). When set, every email to the account uses it.
_Avoid_: user locale, language setting

**Request Locale**
The language worked out for a single request from what that request carries. It describes whoever sent the request, who is not necessarily the account holder.
_Avoid_: browser language

## Data & Storage

**Drizzle ORM**
Type-safe database toolkit for TypeScript used for database queries and migrations.

**SeaweedFS**
S3-compatible object storage used for file uploads in local development.

**Valkey**
Key-value store for rate-limit counters, account lockout state and background job queues, shared by every API instance. Sessions are not kept here. See [ADR 0017](../../docs/adr/0017-valkey-replaces-redis.md).
_Avoid_: Redis

**Migration**
Database schema change managed through Drizzle tooling.

**Schema**
Database table structure definition.

**Repository**
Data access layer that encapsulates database queries.

**Row Id**
A record's primary key. Time-ordered, used inside the system, and not a secret. See [ADR 0010](../../docs/adr/0010-auth-ids-stay-text-uuidv7.md).
_Avoid_: uuid, pk

**Public Id**
An identifier that leaves the system: in a URL, the UI, a cookie value, an object-storage key or a request id. Random, carries no creation time, and safe to treat as hard to guess. See [ADR 0011](../../docs/adr/0011-public-ids-are-nanoid.md).
_Avoid_: slug, token, nanoid

## API Concepts

**Endpoint**
A specific URL path and HTTP method combination that performs an action.

**Route Handler**
Function that processes requests for a specific endpoint.

**Middleware**
Function that processes requests before they reach the route handler.

**Validation Schema**
Zod schema that defines expected request data structure.

**Rate Limiting**
Restricting the number of requests a client can make in a time window. The API has two limiters: Auth Rate Limiting and Route Rate Limiting.

**Auth Rate Limiting**
The limits on every auth request, owned by Better Auth, with stricter limits for sign-in, two-factor, password reset and passkey requests. See [ADR 0006](../../docs/adr/0006-better-auth-owns-auth-rate-limiting.md).

**Account Lockout**
Password sign-in refused for one email address, from any client, after too many consecutive wrong passwords: every 30 failures lock it, for 15 minutes, then 1 hour, then 4 hours, staying at 4 hours. A correct password or a day without failures starts again at 15 minutes; a lock always ends on its own. Unknown addresses are counted and refused the same way. Within NIST SP 800-63B and OWASP ASVS (at most 100 failures an hour per account). Second-factor codes have their own, fixed lockout (Better Auth's). See `AUTH_ACCOUNT_SIGN_IN_LOCKOUT`.
_Avoid_: account lock

**Route Rate Limiting**
An optional limit a developer adds to one of their own routes, keyed on the signed-in user or else the client IP. No route uses it out of the box; it never covers auth requests.

**CORS (Cross-Origin Resource Sharing)**
Security mechanism that controls which origins can access the API.

**CSRF (Cross-Site Request Forgery)**
Attack where unauthorized commands are transmitted from a trusted user.

## Service Architecture

**Service Layer**
Business logic layer that orchestrates operations across repositories.

**Repository Layer**
Data access layer that interacts with the database.

**Route Layer**
HTTP request handling layer that validates input and calls services.

**Lazy Initialization**
Pattern where resources are created only when first needed, not at import time.

**Dependency Injection**
Pattern where dependencies are provided to a class rather than created internally.

## Security

**scrypt**
Password hashing algorithm for account passwords, at the OWASP-recommended cost (N=2^16, r=8, p=2), via
`createPasswordHasher` in `auth.password-hash.ts`. Each hash records its cost; a hash at an older cost (including
Better Auth's default) still verifies and is replaced at the next password sign-in. Not bcrypt or Argon2.

**Salt**
Random data added to passwords before hashing.

**Hash**
One-way cryptographic function output, used for password storage.

**Token**
A single-use secret carried in a Link Email's link (password reset, email verification, email change) that lets whoever holds it act as the user for that one action. It must never reach a log, trace or error report.
_Avoid_: Session token (that is the Session's cookie), code (an OAuth authorization code is a different secret)

**Presigned URL**
Temporary URL that grants access to a private S3 object.

**ClamAV**
Antivirus engine that scans the final bytes of an upload before they reach storage, reached through the `clamscan` client. Gated by `ANTIVIRUS_ENABLED`; when on, the upload fails closed if the scanner errors.

**Scan Status**
The verdict recorded on a stored object while antivirus is on: pending (stored but not yet scanned), scanning, clean, infected, error, or too-large (over the webhook scan size cap, so never scanned). Only an object whose bytes passed a scan is clean, and only a clean object may be read. An object with no Scan Status is refused like a pending one. While antivirus is off, objects carry none and reads do not ask for one.
_Avoid_: scan result (that is one scan's outcome), scan tag

## Monitoring & Operations

**Audit Event**
A security-relevant action recorded as one entry in the Audit Log: a sign-in, a credential or role change, an admin action against an account. Every Security Event is also an Audit Event; most Audit Events are not emailed.
_Avoid_: security event (for the wider set), audit entry, log row

**Audit Log**
The append-only record of Audit Events, kept for compliance and investigation.

**Health Check**
Endpoint that reports service and dependency status.

**Circuit Breaker**
Pattern that prevents cascading failures by stopping requests to failing services.

**Retry Strategy**
Policy for retrying failed operations with backoff.

**Graceful Degradation**
Continuing to operate with reduced functionality when dependencies fail.

## Development

**Hono**
Fast, lightweight web framework for building APIs.

**Zod**
TypeScript-first schema validation library.

**Vitest**
Testing framework for unit and integration tests.

**Biome**
Linter and formatter for code quality.

**Turbo**
Monorepo build system for orchestrating builds.

**pnpm**
Fast, disk-efficient package manager.

## Deployment

**Coolify**
Self-hosted deployment platform used for production.

**Docker**
Containerization platform for packaging applications.

**Environment**
Where the API runs: development (a developer's own machine), staging or production. One setting names it, and it has no default: an API that is not told its Environment does not start.

**Deployed Environment**
Staging or production. Every protection is on in a Deployed Environment; staging differs from production only in names (its storage buckets and its error-reporting tag).

**Environment Variable**
Configuration value stored outside code (e.g., API keys).

**Build Time**
When the application is compiled/bundled.

**Runtime**
When the application is executing.

**TTL (Time To Live)**
Duration before a cached item or session expires.

## HTTP & REST

**GET**
HTTP method for retrieving resources (idempotent, safe).

**POST**
HTTP method for creating resources.

**PATCH**
HTTP method for partial resource updates.

**DELETE**
HTTP method for removing resources.

**Idempotent**
Operation that produces the same result when called multiple times.

**Status Code**
Three-digit number indicating the result of an HTTP request.

**Request Body**
Data sent with POST/PATCH requests.

**Query Parameter**
URL parameter for filtering or pagination (e.g., `?page=1`).

**Header**
Metadata sent with HTTP requests/responses.

**Cookie**
Small piece of data stored by the browser and sent with requests.
