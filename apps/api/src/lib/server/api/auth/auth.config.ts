import {
  APP_NAME,
  AUTH_BASE_PATH,
  AUTH_CLIENT_IP_HEADER,
  AUTH_SESSION_EXPIRES_IN,
  AUTH_SESSION_FRESH_AGE,
  AUTH_SESSION_UPDATE_AGE,
  DEFAULT_COOKIE_ATTRIBUTES,
  LAST_LOGIN_METHOD_COOKIE,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  RoleName,
  TWO_FACTOR_ACCOUNT_LOCKOUT,
  TWO_FACTOR_OTP_PERIOD_MINUTES,
} from '@adelie/shared';
import { passkey } from '@better-auth/passkey';
import { type BetterAuthOptions, betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { admin, lastLoginMethod, openAPI, twoFactor } from 'better-auth/plugins';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { usesSecureCookies } from '#lib/server/api/common/utils/cookies';
import { uuidv7 } from '#lib/server/api/common/utils/crypto';
import type { ClientIpOptions } from '#lib/server/api/common/utils/ip';
import type * as drizzleSchema from '#lib/server/api/databases/postgres/drizzle-schema';
import type { Mailer } from '#lib/server/api/mail/interfaces/mailer.interface';
import { TwoFactorOtpEmail } from '#lib/server/api/mail/templates/two-factor-otp.template';
import { type AccountLockoutStorage, accountLockout } from './auth.account-lockout';
import { verifyAdminCreatedUser } from './auth.admin-created-verified';
import { adminPasswordSetOnCreate, adminPasswordSetOnUpdate } from './auth.admin-password-set';
import { type CaptchaConfig, captchaPlugin, createCaptchaHealth } from './auth.captcha';
import type { UserCreateBefore } from './auth.database-hooks';
import { freshSessionGuard } from './auth.fresh-session';
import { createHibpHealth } from './auth.hibp-status';
import { type AuthMailLogger, createAuthMail, toMailRecipient } from './auth.mail';
import { passwordAccountGuard } from './auth.password-account-guard';
import { createPasswordHasher, type PasswordHasher } from './auth.password-hash';
import { hibpScreening, passwordPolicyHook } from './auth.password-policy';
import { passwordRehash } from './auth.password-rehash';
import { ac, roles } from './auth.permissions';
import { mailLocale, preferredLanguageField, seedPreferredLanguage } from './auth.preferred-language';
import type { ProviderHealth } from './auth.provider-health';
import { type AuthRateLimitStorage, authRateLimitOptions } from './auth.rate-limit';
import { replacedSession } from './auth.replaced-session';
import { roleGuard } from './auth.role-guard';
import { secondFactorGuard } from './auth.second-factor';
import { capSessionLifetime } from './auth.session-lifetime';
import { uniformSignUpResponse } from './auth.sign-up-response';
import { socialProvidersOption } from './auth.social';
import { socialTwoFactorRedirect, withSocialSignInChallenge } from './auth.social-two-factor';

/** Stand-ins for values {@link createOfflineAuth} callers never use for real (no connection, no env). */
const AUTH_PLACEHOLDER = {
  secret: 'better-auth-cli-placeholder-secret-0000',
  baseURL: 'http://localhost',
  passkey: { rpID: 'localhost', rpName: APP_NAME, origin: 'http://localhost' },
} as const;

/** WebAuthn relying-party settings. `origin` must be the web origin the browser runs on. */
export interface PasskeyConfig {
  rpID: string;
  rpName: string;
  origin: string;
}

export interface CreateAuthOptions {
  database: BetterAuthOptions['database'];
  secret: string;
  baseURL: string;
  trustedOrigins: string[];
  /** Name shown in authenticator apps for TOTP enrolment. */
  twoFactorIssuer: string;
  passkey: PasskeyConfig;
  mailer: Mailer;
  /** Where a Security Event email that could not be sent is recorded. */
  mailLog?: AuthMailLogger;
  /**
   * Whether anyone may register an account. This is the single gate for sign-up: every sign-up
   * method must honor it (auth.sign-up.test.ts fails when an ungated sign-up endpoint appears).
   * Server-side user creation (the seed, the admin plugin) is not sign-up and is never blocked.
   */
  signUpEnabled: boolean;
  /** Defaults to off: one role per user. */
  allowMultipleRoles?: boolean;
  /**
   * Screening new passwords against Have I Been Pwned: carries the on/off switch and records each check's outcome in
   * Provider Health. Defaults to on; an outage rejects the request while on.
   */
  hibpStatus?: ProviderHealth;
  /** Requires a Captcha Token on anonymous auth endpoints. Omit to leave captcha off. */
  captcha?: CaptchaConfig;
  /** Records each verification's outcome in Provider Health. */
  captchaStatus?: ProviderHealth;
  /**
   * Where rate-limit counters live. Omit to turn auth rate limiting off (tests, `DISABLE_RATE_LIMIT`);
   * Better Auth's own default would limit in production only, over per-process memory.
   */
  rateLimitStorage?: AuthRateLimitStorage;
  /**
   * Where failed password sign-ins are counted per email address, across clients (`AUTH_ACCOUNT_SIGN_IN_LOCKOUT`).
   * Omit to leave that count off, as with `rateLimitStorage`. Second-factor codes are counted per account by Better
   * Auth's two-factor lockout regardless.
   */
  accountLockoutStorage?: AccountLockoutStorage;
  /**
   * Serves Better Auth's OpenAPI schema at `${AUTH_BASE_PATH}/open-api/generate-schema`, which the app's self-hosted
   * reference (`/api/reference`) shows beside the app's own document. Better Auth's own page at
   * `${AUTH_BASE_PATH}/reference` stays off: it loads its script unpinned from a CDN (#235). Off by default; callers
   * turn it on outside production.
   */
  openApiReference?: boolean;

  /**
   * How the client IP is read, the same value `rateLimit()` uses (see `clientIpOptionsFromEnvs`). Only with `trustProxy`
   * is it read, from {@link AUTH_CLIENT_IP_HEADER}; otherwise no request header is trusted. Defaults to off, with no
   * trusted proxies: only a single address counts.
   */
  clientIp?: ClientIpOptions;

  /**
   * Social login providers, already filtered to the configured ones. Omit for none: nothing is registered.
   * The sign-up gate is applied here, so a provider sign-in for an unknown email follows `signUpEnabled`.
   */
  socialProviders?: BetterAuthOptions['socialProviders'];

  /**
   * How account passwords are hashed. Defaults to scrypt at the OWASP-recommended cost; only tests pass a cheaper one,
   * so the many sign-ups they run stay fast.
   */
  passwordHasher?: PasswordHasher;
}

/** Better Auth's Drizzle adapter over our schema. Table names are plural (`users`, `sessions`, ...). */
export function drizzleAuthDatabase(db: NodePgDatabase<typeof drizzleSchema>): BetterAuthOptions['database'] {
  return drizzleAdapter(db, { provider: 'pg', usePlural: true });
}

/**
 * Auth tables use `text` ids from our uuidv7 so they sort roughly by creation time. Domain tables
 * get the same ids from `primaryId()`; ADR 0010 explains why they are not native `uuid`.
 */
export function generateAuthId(): string {
  return uuidv7();
}

/**
 * Runs `databaseHooks.user.create.before` hooks in order, each one seeing the user the previous one returned. A hook
 * that returns `false` stops the create, as Better Auth's own single hook would.
 */
function chainUserCreateBefore(...hooks: UserCreateBefore[]): UserCreateBefore {
  return async (user, context) => {
    let current = user;
    for (const hook of hooks) {
      const result = await hook(current, context);
      if (result === false) return false;
      if (typeof result === 'object') current = { ...current, ...result.data };
    }
    return { data: current };
  };
}

/**
 * Builds the Better Auth instance. Pure: it opens no connections, so callers control when
 * it is created (lazily at runtime via {@link AuthService}, with a mock db for the CLI, or
 * over the memory adapter in tests).
 */
export function createAuth({
  database,
  secret,
  baseURL,
  trustedOrigins,
  twoFactorIssuer,
  passkey: passkeyConfig,
  mailer,
  mailLog,
  signUpEnabled,
  allowMultipleRoles = false,
  hibpStatus = createHibpHealth({ enabled: true }),
  captcha: captchaConfig,
  captchaStatus = createCaptchaHealth({ enabled: Boolean(captchaConfig) }),
  rateLimitStorage,
  accountLockoutStorage,
  openApiReference = false,
  clientIp = { trustProxy: false, trustedProxies: [] },
  socialProviders = {},
  passwordHasher = createPasswordHasher(),
}: CreateAuthOptions) {
  const authMail = createAuthMail(mailer, mailLog);
  return betterAuth({
    appName: APP_NAME,
    secret,
    baseURL,
    basePath: AUTH_BASE_PATH,
    trustedOrigins,
    database,
    rateLimit: authRateLimitOptions(rateLimitStorage),
    session: {
      expiresIn: AUTH_SESSION_EXPIRES_IN,
      updateAge: AUTH_SESSION_UPDATE_AGE,
      freshAge: AUTH_SESSION_FRESH_AGE,
      // Every request reads the session row, so a revoked session or a changed role applies at once.
      cookieCache: { enabled: false },
    },
    socialProviders: socialProvidersOption(socialProviders, signUpEnabled),
    verification: {
      // Identifiers carry live secrets (`reset-password:<token>`), so only their SHA-256 is stored. Lookups fall back to
      // the plain identifier, so links issued before hashing still work until they expire.
      storeIdentifier: 'hashed',
    },
    account: {
      // Provider access and refresh tokens are encrypted with the auth secret before they are stored (NIST SC-28).
      // A row written before this was on still reads: Better Auth passes a value that does not look encrypted through
      // as plain text, and the next refresh or sign-in rewrites it encrypted.
      encryptOAuthTokens: true,
      accountLinking: {
        // A provider sign-in links to the existing account with the same email only when the provider reports
        // that email as verified (and the local one is verified too). No provider is trusted regardless: an
        // unverified email never links. Linking from settings needs the same email on both sides.
        enabled: true,
        trustedProviders: [],
        allowDifferentEmails: false,
        // The last remaining sign-in account cannot be unlinked.
        allowUnlinkingAll: false,
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendVerificationEmail: authMail.sendVerificationEmail,
      afterEmailVerification: authMail.notifyEmailChanged,
    },
    user: {
      // The confirmation link goes to the new address (through `sendVerificationEmail`); the old
      // address is told afterwards by `emailVerification.afterEmailVerification`. Starting a change
      // needs a fresh session (`freshSessionGuard`), as do the admin actions that change a user.
      changeEmail: { enabled: true },
      // Needs the account password (or a fresh session). Sessions, accounts, two-factor and passkey
      // rows go with the user: the foreign keys cascade (see auth.delete-user.test.ts).
      deleteUser: { enabled: true },
      // The Preferred Language every email to the account is written in (`null`: follow the Request Locale).
      additionalFields: { locale: preferredLanguageField },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: !signUpEnabled,
      // Password sign-in refuses an unverified email (403 EMAIL_NOT_VERIFIED), so open sign-up gives no session until
      // the emailed link is clicked. It also makes sign-up with a taken address answer 200 with no session and no email
      // (hashing the password either way), and `uniformSignUpResponse` gives both the same body, so sign-up does not
      // reveal which addresses have accounts. Users the admin plugin creates start verified (`verifyAdminCreatedUser`);
      // social sign-in follows each provider's own setting.
      requireEmailVerification: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      // scrypt at an OWASP-recommended cost; hashes Better Auth wrote at its weaker default still verify, and
      // `passwordRehash` replaces them at the next password sign-in.
      password: { hash: passwordHasher.hash, verify: passwordHasher.verify },
      sendResetPassword: authMail.sendResetPassword,
      onPasswordReset: authMail.notifyPasswordChanged,
      // A stolen session must not outlive the reset. The adapter runs without transactions, so sessions
      // go first: a failed password write then leaves the old password, never a new one beside live sessions.
      revokeSessionsOnPasswordReset: true,
    },
    databaseHooks: {
      user: { create: { before: chainUserCreateBefore(seedPreferredLanguage, verifyAdminCreatedUser) } },
      // An Admin Password Set ends the user's Sessions just before the password is written, as a password reset does.
      account: { create: { before: adminPasswordSetOnCreate }, update: { before: adminPasswordSetOnUpdate } },
      // Refreshes slide the expiry forward, but never past the absolute lifetime from sign-in.
      session: { update: { before: capSessionLifetime } },
    },
    hooks: {
      before: passwordPolicyHook,
      after: authMail.afterHook,
    },
    plugins: [
      // Roles live in the user's `role` field. The plugin declares it `input: false`, so no
      // sign-up or update-user body can set it; only admin endpoints (or the server) can.
      admin({
        ac,
        roles,
        defaultRole: RoleName.USER,
        adminRoles: [RoleName.ADMIN],
      }),
      // TOTP, emailed OTP and recovery (backup) codes. TOTP secrets and backup codes are
      // encrypted with the auth secret. Enrolment is confirmed with a first valid code. The challenge also follows a
      // social sign-in (ADR 0012).
      withSocialSignInChallenge(
        twoFactor({
          issuer: twoFactorIssuer,
          // Wrong codes per account, from any client; pinned rather than left to the library default.
          accountLockout: { enabled: true, ...TWO_FACTOR_ACCOUNT_LOCKOUT },
          otpOptions: {
            period: TWO_FACTOR_OTP_PERIOD_MINUTES,
            // Only the code's SHA-256 is stored. A code emailed before hashing is refused as wrong (one counted failure)
            // and the user asks for a new one; such codes expired within the period anyway.
            storeOTP: 'hashed',
            async sendOTP({ user, otp }) {
              await mailer.send({
                to: toMailRecipient(user),
                template: new TwoFactorOtpEmail(otp, TWO_FACTOR_OTP_PERIOD_MINUTES, mailLocale(user)),
              });
            },
          },
        }),
      ),
      // Passkeys and hardware security keys (WebAuthn). The relying party comes from env.
      passkey({
        rpID: passkeyConfig.rpID,
        rpName: passkeyConfig.rpName,
        origin: passkeyConfig.origin,
      }),
      ...hibpScreening(hibpStatus),
      // Remembers how the user last signed in, in a browser-readable cookie only (no `storeInDatabase`,
      // so no schema change) for the login page's hint. Not a secret and not used for access decisions.
      lastLoginMethod({ cookieName: LAST_LOGIN_METHOD_COOKIE }),
      // Only registered when captcha is on, so off means no behaviour change. Its `onRequest` runs before every hook.
      ...(captchaConfig ? [captchaPlugin(captchaConfig, captchaStatus)] : []),
      ...(openApiReference ? [openAPI({ disableDefaultReference: true })] : []),
      // Before the role guard, so an admin without a Second Factor is refused the same way on every admin endpoint.
      secondFactorGuard(),
      roleGuard(allowMultipleRoles),
      passwordAccountGuard(),
      passwordRehash(passwordHasher),
      ...(accountLockoutStorage ? [accountLockout(accountLockoutStorage)] : []),
      freshSessionGuard(),
      uniformSignUpResponse(),
      // Per-plugin after-hook, since the top-level `hooks.after` slot is taken by the mail hook. Must come after twoFactor.
      replacedSession(),
      // Must come after replacedSession, which reads the two-factor plugin's JSON answer that this replaces with a redirect.
      socialTwoFactorRedirect(),
    ],
    // An unexpected error leaves the handler for the app's errorHandler, which answers with the generic message and logs
    // it redacted against the request id. Otherwise Better Auth's router prints it raw to the console (a query error
    // there carries its parameters, such as a session token) and answers an empty 500. An APIError is still answered
    // by Better Auth, with its own status and body.
    onAPIError: { throw: true },
    advanced: {
      ipAddress: { ipAddressHeaders: clientIp.trustProxy ? [AUTH_CLIENT_IP_HEADER] : [], trustedProxies: clientIp.trustedProxies },
      useSecureCookies: usesSecureCookies(baseURL),
      defaultCookieAttributes: { ...DEFAULT_COOKIE_ATTRIBUTES },
      database: {
        generateId: generateAuthId,
      },
    },
  });
}

/**
 * A Better Auth instance for tooling that reads the configuration or writes rows directly (the schema generator, the
 * seed, schema tests): it sends no mail and serves no browser. Server-side user creation is not sign-up, so the closed
 * sign-up gate never blocks the seed.
 */
export function createOfflineAuth(options: Pick<CreateAuthOptions, 'database'> & Partial<CreateAuthOptions>) {
  return createAuth({
    secret: AUTH_PLACEHOLDER.secret,
    baseURL: AUTH_PLACEHOLDER.baseURL,
    trustedOrigins: [],
    twoFactorIssuer: APP_NAME,
    passkey: AUTH_PLACEHOLDER.passkey,
    mailer: { send: async () => {} },
    signUpEnabled: false,
    ...options,
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type AuthSession = Auth['$Infer']['Session']['session'];
export type AuthUser = Auth['$Infer']['Session']['user'];
