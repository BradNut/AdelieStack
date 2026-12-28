<script lang="ts">
	import { AuthCallbackPath, changeEmailDto } from '@adelie/shared';
	import { fromAction } from 'svelte/attachments';
	import { defaults, setError, superForm } from 'sveltekit-superforms';
	import { zod4, zod4Client } from 'sveltekit-superforms/adapters';
	import { authClient } from '#lib/auth-client.ts';
	import { authErrorMessage } from '#lib/client/auth-form.ts';
	import { withFreshSession } from '#lib/client/fresh-session.svelte.ts';
	import { ReplayActionKey } from '#lib/client/reauth-replay.svelte.ts';
	import * as Alert from '#lib/components/ui/alert/index.ts';
	import * as Card from '#lib/components/ui/card/index.ts';
	import * as Form from '#lib/components/ui/form/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import * as m from '#lib/paraglide/messages.js';

	const { data } = $props();

	/** The address a confirmation was sent to, until the user follows the link. */
	let pendingEmail = $state<string | null>(null);

	const sf_email = superForm(defaults(zod4(changeEmailDto)), {
		SPA: true,
		validators: zod4Client(changeEmailDto),
		resetForm: true,
		async onUpdate({ form }) {
			if (!form.valid) return;
			// A stale session is asked to sign in again; the change then starts without resubmitting, after a provider
			// redirect too.
			const { error } = await withFreshSession(
				() => authClient.changeEmail({ newEmail: form.data.email, callbackURL: AuthCallbackPath.EMAIL_CHANGED }),
				{ key: ReplayActionKey.CHANGE_EMAIL, args: { newEmail: form.data.email } },
			);
			if (error) return setError(form, 'email', authErrorMessage(error, m.email_change_failed()));
			pendingEmail = form.data.email;
		},
	});

	const { form: emailForm, enhance: emailEnhance } = sf_email;
</script>

<svelte:head>
	<title>Acme | Email</title>
</svelte:head>

<Card.Root>
	<Card.Header>
		<Card.Title>Email address</Card.Title>
		<Card.Description>
			Your account email is <span data-testid="current-email">{data.authedUser?.email}</span>.
		</Card.Description>
	</Card.Header>
	<form method="POST" {@attach fromAction(emailEnhance)}>
		<Card.Content class="grid gap-4">
			{#if pendingEmail}
				<Alert.Root data-testid="email-change-pending">
					<Alert.Description>
						If {pendingEmail} can be used, we're sending a confirmation link there. It can take a few minutes. Your email stays {data.authedUser?.email} until you follow it.
					</Alert.Description>
				</Alert.Root>
			{/if}
			<Form.Field form={sf_email} name="email">
				<Form.Control>
					{#snippet children({ props })}
						<Form.Label>New email</Form.Label>
						<Input {...props} type="email" autocomplete="email" bind:value={$emailForm.email} />
					{/snippet}
				</Form.Control>
				<Form.FieldErrors />
			</Form.Field>
		</Card.Content>
		<Card.Footer class="border-t px-6 py-4">
			<Form.Button>Change email</Form.Button>
		</Card.Footer>
	</form>
</Card.Root>
