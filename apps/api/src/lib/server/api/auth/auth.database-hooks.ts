import type { BetterAuthOptions } from 'better-auth';

// Better Auth declares its database hooks inline in BetterAuthOptions and exports no named type for one.
type DatabaseHooks = NonNullable<BetterAuthOptions['databaseHooks']>;

/** A Better Auth `databaseHooks.user.create.before` hook. */
export type UserCreateBefore = NonNullable<NonNullable<NonNullable<DatabaseHooks['user']>['create']>['before']>;

/** A Better Auth `databaseHooks.account.create.before` hook. */
export type AccountCreateBefore = NonNullable<NonNullable<NonNullable<DatabaseHooks['account']>['create']>['before']>;

/** A Better Auth `databaseHooks.account.update.before` hook. */
export type AccountUpdateBefore = NonNullable<NonNullable<NonNullable<DatabaseHooks['account']>['update']>['before']>;
