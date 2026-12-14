import { AUTH_SESSION_FRESH_AGE, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, RoleName, SocialProvider } from '@adelie/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHibpHealth } from '#lib/server/api/auth/auth.hibp-status';
import { type AuthRequest, ageSessions, cookiesFrom, enrolPasskey, TEST_USER } from '../../../../../test/auth-http';
import { createTestAuth, stubGoogleUserInfo } from '../../../../../test/auth-instance';
import { mockHibp, PWNED_PASSWORD } from '../../../../../test/mocks/hibp.mock';

const { password: PASSWORD } = TEST_USER;
const NEW_PASSWORD = 'Another-horse-9';
const ADMIN_EMAIL = 'admin@example.com';
const TARGET_EMAIL = 'target@example.com';
/** The verified Google profile a social sign-in brings, for a user with no Password Account. */
const SOCIAL_EMAIL = 'social@example.com';
const OTHER_EMAIL = 'other@example.com';
/** A session age just past the fresh age, so the session is stale. */
const STALE_AGE = AUTH_SESSION_FRESH_AGE + 60;

let t: ReturnType<typeof createTestAuth>;
let request: AuthRequest;
let targetId: string;

beforeEach(async () => {
  // Screening on, against a stubbed HIBP that knows only PWNED_PASSWORD.
  mockHibp([PWNED_PASSWORD]);
  t = createTestAuth({
    hibpStatus: createHibpHealth({ enabled: true }),
    socialProviders: {
      google: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        verifyIdToken: async () => true,
        getUserInfo: stubGoogleUserInfo(SOCIAL_EMAIL),
      },
    },
  });
  ({ request } = t);
  const { user: admin } = await t.auth.api.createUser({ body: { name: 'Admin', email: ADMIN_EMAIL, password: PASSWORD, role: RoleName.ADMIN } });
  // Admin capabilities need a Second Factor (ADR 0014).
  await enrolPasskey(t.auth, admin.id);
  const { user: target } = await t.auth.api.createUser({ body: { name: 'Target', email: TARGET_EMAIL, password: PASSWORD, role: RoleName.USER } });
  targetId = target.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function signIn(email: string, password = PASSWORD) {
  const res = await request('/sign-in/email', { body: { email, password } });
  expect(res.status).toBe(200);
  return cookiesFrom(res);
}

async function isSignedIn(cookie: string) {
  return (await (await request('/get-session', { cookie })).json()) !== null;
}

/** Signs in (and up) with Google's id token: the user gets a session but no Password Account. */
async function signInWithGoogle() {
  const res = await request('/sign-in/social', { body: { provider: SocialProvider.GOOGLE, idToken: { token: 'provider-token' } } });
  expect(res.status).toBe(200);
  return cookiesFrom(res);
}

function setPassword(cookie: string, body: Record<string, unknown>) {
  return request('/admin/set-user-password', { cookie, body });
}

describe('an Admin Password Set', () => {
  it('ends every session the user held', async () => {
    const first = await signIn(TARGET_EMAIL);
    const second = await signIn(TARGET_EMAIL);
    const admin = await signIn(ADMIN_EMAIL);

    expect((await setPassword(admin, { userId: targetId, newPassword: NEW_PASSWORD })).status).toBe(200);

    expect(await isSignedIn(first)).toBe(false);
    expect(await isSignedIn(second)).toBe(false);
  });

  it('ends the sessions of a user it gives a first password, who then signs in with it', async () => {
    const social = await signInWithGoogle();
    const socialId = t.db.user.find((user) => user.email === SOCIAL_EMAIL)?.id;
    const admin = await signIn(ADMIN_EMAIL);

    expect((await setPassword(admin, { userId: socialId, newPassword: NEW_PASSWORD })).status).toBe(200);

    expect(await isSignedIn(social)).toBe(false);
    expect(await isSignedIn(await signIn(SOCIAL_EMAIL, NEW_PASSWORD))).toBe(true);
  });

  it('ends an impersonation session of the user', async () => {
    const admin = await signIn(ADMIN_EMAIL);
    const impersonating = await request('/admin/impersonate-user', { cookie: admin, body: { userId: targetId } });
    expect(impersonating.status).toBe(200);
    const asTarget = cookiesFrom(impersonating, admin);
    const otherAdmin = await signIn(ADMIN_EMAIL);

    expect((await setPassword(otherAdmin, { userId: targetId, newPassword: NEW_PASSWORD })).status).toBe(200);

    expect(await isSignedIn(asTarget)).toBe(false);
  });

  it("keeps the administrator's session when the user is someone else", async () => {
    await signIn(TARGET_EMAIL);
    const admin = await signIn(ADMIN_EMAIL);

    expect((await setPassword(admin, { userId: targetId, newPassword: NEW_PASSWORD })).status).toBe(200);

    expect(await isSignedIn(admin)).toBe(true);
  });

  it("ends the administrator's own sessions when they set their own password", async () => {
    const otherDevice = await signIn(ADMIN_EMAIL);
    const admin = await signIn(ADMIN_EMAIL);
    const adminId = t.db.user.find((user) => user.email === ADMIN_EMAIL)?.id;

    expect((await setPassword(admin, { userId: adminId, newPassword: NEW_PASSWORD })).status).toBe(200);

    expect(await isSignedIn(admin)).toBe(false);
    expect(await isSignedIn(otherDevice)).toBe(false);
  });

  it('ends every session even when the request asks to keep them', async () => {
    const cookie = await signIn(TARGET_EMAIL);
    const admin = await signIn(ADMIN_EMAIL);

    expect((await setPassword(admin, { userId: targetId, newPassword: NEW_PASSWORD, revokeSessions: false })).status).toBe(200);

    expect(await isSignedIn(cookie)).toBe(false);
  });
});

describe('a rejected Admin Password Set ends no session', () => {
  it.each([
    {
      reason: 'from a caller who is not an administrator',
      caller: async () => {
        await t.auth.api.createUser({ body: { name: 'Other', email: OTHER_EMAIL, password: PASSWORD, role: RoleName.USER } });
        return signIn(OTHER_EMAIL);
      },
      body: () => ({ userId: targetId, newPassword: NEW_PASSWORD }),
    },
    {
      reason: 'with a password under the minimum length',
      caller: () => signIn(ADMIN_EMAIL),
      body: () => ({ userId: targetId, newPassword: 'x'.repeat(MIN_PASSWORD_LENGTH - 1) }),
    },
    {
      reason: 'with a password over the maximum length',
      caller: () => signIn(ADMIN_EMAIL),
      body: () => ({ userId: targetId, newPassword: 'x'.repeat(MAX_PASSWORD_LENGTH + 1) }),
    },
    {
      reason: 'with a breached password',
      caller: () => signIn(ADMIN_EMAIL),
      body: () => ({ userId: targetId, newPassword: PWNED_PASSWORD }),
    },
    {
      reason: 'with a password the policy refuses',
      caller: () => signIn(ADMIN_EMAIL),
      body: () => ({ userId: targetId, newPassword: ` ${NEW_PASSWORD}` }),
    },
    {
      reason: 'for an unknown user',
      caller: () => signIn(ADMIN_EMAIL),
      body: () => ({ userId: 'no-such-user', newPassword: NEW_PASSWORD }),
    },
    {
      reason: 'from an administrator whose session is not fresh',
      caller: async () => {
        const cookie = await signIn(ADMIN_EMAIL);
        ageSessions(t.db, STALE_AGE);
        return cookie;
      },
      body: () => ({ userId: targetId, newPassword: NEW_PASSWORD }),
    },
    {
      reason: 'from an administrator with no Second Factor',
      caller: async () => {
        await t.auth.api.createUser({ body: { name: 'Other', email: OTHER_EMAIL, password: PASSWORD, role: RoleName.ADMIN } });
        return signIn(OTHER_EMAIL);
      },
      body: () => ({ userId: targetId, newPassword: NEW_PASSWORD }),
    },
  ])('$reason', async ({ caller, body }) => {
    const target = await signIn(TARGET_EMAIL);
    const cookie = await caller();

    const res = await setPassword(cookie, body());

    expect(res.ok).toBe(false);
    expect(await isSignedIn(target)).toBe(true);
    expect(await isSignedIn(cookie)).toBe(true);
  });
});
