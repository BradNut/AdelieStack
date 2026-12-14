import type { GenericEndpointContext } from 'better-auth';
import { isRecord } from '#lib/server/api/common/utils/is-record';
import type { AccountCreateBefore, AccountUpdateBefore } from './auth.database-hooks';
import { AuthEndpoint } from './auth.endpoints';

/**
 * Ends every Session of the user an Admin Password Set targets, impersonation sessions and the administrator's own (when
 * setting their own) included, as a completed password reset does. Runs from the account hooks, which Better Auth reaches
 * only after the request has passed every check (permission, length, user exists, and our `hooks.before` guards) and just
 * before the password is written. The adapter runs without transactions, so Sessions go first: a failed write then leaves
 * the old password, never a new one beside live Sessions. Any body field asking to keep the Sessions is ignored.
 *
 * Upstream: better-auth/better-auth#9861 (fixing better-auth/better-auth#9855) would revoke after the write instead. Keep
 * this while upstream still revokes after the write.
 */
async function endSessionsOnAdminPasswordSet(context: GenericEndpointContext | null): Promise<void> {
  if (context?.path !== AuthEndpoint.ADMIN_SET_USER_PASSWORD) return;
  const userId = isRecord(context.body) ? context.body.userId : undefined;
  // Better Auth has already found this user, so the id is always a string here; anything else is not our write.
  if (typeof userId !== 'string') return;
  await context.context.internalAdapter.deleteUserSessions(userId);
}

/** `databaseHooks.account.update.before`: an Admin Password Set on a user who has a Password Account. */
export const adminPasswordSetOnUpdate: AccountUpdateBefore = async (_account, context) => {
  await endSessionsOnAdminPasswordSet(context);
};

/** `databaseHooks.account.create.before`: an Admin Password Set that creates the user's first Password Account. */
export const adminPasswordSetOnCreate: AccountCreateBefore = async (_account, context) => {
  await endSessionsOnAdminPasswordSet(context);
};
