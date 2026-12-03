import { RESET_PASSWORD_PATH } from './auth-paths';
import { SECONDS_PER_DAY, SECONDS_PER_HOUR, SECONDS_PER_MINUTE } from './auth-session';
import { TWO_FACTOR_OTP_PERIOD_MINUTES } from './mfa-limits';

/** A rate-limit rule: at most `max` requests per client and path in a window of `window` seconds. */
export interface AuthRateLimitRule {
  window: number;
  max: number;
}

/** Applies to every auth endpoint without a rule of its own. */
export const AUTH_RATE_LIMIT_DEFAULT: AuthRateLimitRule = { window: 60, max: 100 };

/** For endpoints that check a credential or a code, where every request is a guess. */
export const AUTH_RATE_LIMIT_STRICT: AuthRateLimitRule = { window: 60, max: 5 };

/**
 * For endpoints that send an email, so repeated requests cannot flood an inbox. The window is how
 * long an emailed two-factor code stays valid ({@link TWO_FACTOR_OTP_PERIOD_MINUTES}).
 */
export const AUTH_RATE_LIMIT_EMAIL: AuthRateLimitRule = {
  window: TWO_FACTOR_OTP_PERIOD_MINUTES * SECONDS_PER_MINUTE,
  max: 3,
};

/**
 * For email sign-up, against bulk account creation and using our verification emails to send to many
 * addresses. Not the email rule on purpose: a sign-up with an address that already has an account is
 * refused and sends no email, so sign-up cannot flood one inbox, and a limit that tight per client IP
 * would block people signing up together from a shared IP (an office, a NAT).
 */
export const AUTH_RATE_LIMIT_SIGN_UP: AuthRateLimitRule = { window: 3600, max: 10 };

/**
 * Per-path rules: strict exact entries for the endpoints that check a password or a code
 * ({@link AUTH_RATE_LIMIT_CREDENTIAL_PATHS}), email entries for the endpoints that send an email
 * (two-factor code, password reset, verification email), the sign-up entry, a `/sign-in/*` wildcard
 * pinned to the default, and own limits for resetting a password and passkey. Keys are Better Auth
 * paths below the auth base path; `*` matches the rest. The first matching key wins, so exact entries
 * come before the wildcards. Unless a rule matches, Better Auth applies a built-in limit (3 per 10
 * seconds) to `/sign-in*`, `/sign-up*`, `/change-password*` and `/change-email*`, and its two-factor
 * plugin does the same for `/two-factor/*`: hence the pin, and exact entries for every two-factor
 * endpoint, `/sign-up/email` and `/change-password` rather than the built-in one.
 */
export const AUTH_RATE_LIMIT_RULES = {
  '/sign-in/email': AUTH_RATE_LIMIT_STRICT,
  '/two-factor/verify-totp': AUTH_RATE_LIMIT_STRICT,
  '/two-factor/verify-otp': AUTH_RATE_LIMIT_STRICT,
  '/two-factor/verify-backup-code': AUTH_RATE_LIMIT_STRICT,
  '/two-factor/disable': AUTH_RATE_LIMIT_STRICT,
  '/two-factor/get-totp-uri': AUTH_RATE_LIMIT_STRICT,
  '/two-factor/generate-backup-codes': AUTH_RATE_LIMIT_STRICT,
  '/two-factor/enable': AUTH_RATE_LIMIT_STRICT,
  '/change-password': AUTH_RATE_LIMIT_STRICT,
  '/verify-password': AUTH_RATE_LIMIT_STRICT,
  '/delete-user': AUTH_RATE_LIMIT_STRICT,
  '/two-factor/send-otp': AUTH_RATE_LIMIT_EMAIL,
  '/sign-up/email': AUTH_RATE_LIMIT_SIGN_UP,
  '/sign-in/*': AUTH_RATE_LIMIT_DEFAULT,
  '/request-password-reset': AUTH_RATE_LIMIT_EMAIL,
  '/send-verification-email': AUTH_RATE_LIMIT_EMAIL,
  [RESET_PASSWORD_PATH]: { window: 300, max: 5 },
  '/passkey/*': { window: 60, max: 10 },
} as const satisfies Record<string, AuthRateLimitRule>;

/**
 * Every endpoint whose request carries a password or a code it checks, so each request is a guess.
 * Each has a strict entry in {@link AUTH_RATE_LIMIT_RULES}; a test fails when an endpoint that
 * checks a password or a code is missing here, or has no rule at least as tight as the strict one.
 * Endpoints that only set a password (sign-up, resetting a password, an admin creating a user or
 * setting a password) are not guesses and are not listed.
 */
export const AUTH_RATE_LIMIT_CREDENTIAL_PATHS = [
  '/sign-in/email',
  '/two-factor/verify-totp',
  '/two-factor/verify-otp',
  '/two-factor/verify-backup-code',
  '/two-factor/disable',
  '/two-factor/get-totp-uri',
  '/two-factor/generate-backup-codes',
  '/two-factor/enable',
  '/change-password',
  '/verify-password',
  '/delete-user',
] as const satisfies readonly (keyof typeof AUTH_RATE_LIMIT_RULES)[];

/**
 * Endpoints below the pinned `/sign-in/*` wildcard that stay on the default on purpose: none of them
 * checks a password or a code, or sends an email. Each must be a real Better Auth path without an
 * exact rule of its own; a test fails otherwise, and when a new sign-in, sign-up or two-factor
 * endpoint is neither listed nor ruled. No two-factor endpoint is listed: each has an exact rule,
 * since all but sending a code check a password or a code.
 */
export const AUTH_RATE_LIMIT_DEFAULT_PATHS = ['/sign-in/social'] as const;

/**
 * An account lockout: once `maxFailedAttempts` consecutive failures are counted, the account is locked for
 * `durationSeconds` from the failure that reached the maximum. Refused attempts are not counted and never extend the
 * lock; when it ends the count starts again from zero, so a lockout is never permanent. A success clears the count.
 */
export interface AccountLockoutPolicy {
  maxFailedAttempts: number;
  durationSeconds: number;
}

/**
 * An escalating account lockout, as in Keycloak's brute-force detection: every `maxFailedAttempts` consecutive failures
 * lock the account, each lock for the next entry of `lockDurationsSeconds` from the failure that reached the threshold,
 * staying at the last entry once reached. Refused attempts are not counted and never extend a lock. A success clears
 * the count and with it the lock history, as does a count left idle for {@link AUTH_ACCOUNT_SIGN_IN_FAILURES_IDLE_EXPIRY};
 * the next lock is then the first again. Never permanent and never needs an admin.
 */
export interface EscalatingLockoutPolicy {
  maxFailedAttempts: number;
  /** Each lock's length in seconds, shortest first; the last one repeats. */
  lockDurationsSeconds: readonly [number, ...number[]];
}

/**
 * Failed password sign-ins per email address, counted across every client address: 30 consecutive failures (Keycloak's
 * default) lock it for 15 minutes, then 1 hour, then 4 hours. Within NIST SP 800-63B (at most 100 consecutive failures)
 * and OWASP ASVS (at most 100 failed attempts an hour per account). Counted until a correct password, not in a window,
 * so waiting out a lock does not reset it. Counted by email address whether or not an account has it, so the refusal
 * reveals nothing.
 */
export const AUTH_ACCOUNT_SIGN_IN_LOCKOUT = {
  maxFailedAttempts: 30,
  lockDurationsSeconds: [15 * SECONDS_PER_MINUTE, SECONDS_PER_HOUR, 4 * SECONDS_PER_HOUR],
} as const satisfies EscalatingLockoutPolicy;

/**
 * Seconds a failed sign-in count is kept after its latest failure. It drops idle counts from Valkey and, with them, the
 * lock history, so an address left alone this long starts again at the shortest lock. Far longer than the longest lock,
 * so a slow guesser is still stopped and escalated.
 */
export const AUTH_ACCOUNT_SIGN_IN_FAILURES_IDLE_EXPIRY = SECONDS_PER_DAY;

/**
 * Better Auth's two-factor account lockout: wrong codes per account, across challenges, factors and client addresses,
 * before verification is locked for `durationSeconds`. A successful verification clears the count. Kept on the
 * two-factor row in Postgres by Better Auth itself.
 */
export const TWO_FACTOR_ACCOUNT_LOCKOUT = {
  maxFailedAttempts: 10,
  durationSeconds: 15 * SECONDS_PER_MINUTE,
} as const satisfies AccountLockoutPolicy;

/**
 * Response header on a throttled (429) request: seconds until the client may retry. Better Auth's limiter sets it, and
 * so does our account lockout.
 */
export const RETRY_AFTER_HEADER = 'x-retry-after';
