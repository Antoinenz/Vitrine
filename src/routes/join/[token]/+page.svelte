<script lang="ts">
	import { enhance } from '$app/forms';
	import { INVITED_ROLES } from '$lib/roles';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let submitting = $state(false);

	const may = $derived(INVITED_ROLES.find((r) => r.id === data.role)?.may);
	const gallery = $derived(data.artist ? `${data.artist}’s gallery` : 'this gallery');
</script>

<svelte:head>
	<title>Join {gallery}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main>
	<div class="card">
		<h1>Join {gallery}</h1>

		{#if !data.role}
			<p class="notice">
				This invitation has been used, withdrawn or left too long. Ask for a new one.
			</p>
		{:else if data.signedInAs}
			<p class="notice">
				You are signed in as {data.signedInAs}. This invitation is for somebody who has no account
				yet: open it where you are not signed in, or sign out first.
			</p>
		{:else}
			<p class="notice">{may}</p>
			<form
				method="POST"
				use:enhance={() => {
					submitting = true;
					return async ({ update }) => {
						await update({ reset: false });
						submitting = false;
					};
				}}
			>
				{#if form?.message}
					<p class="error" role="alert">{form.message}</p>
				{/if}

				<label for="email">Email</label>
				<input
					id="email"
					name="email"
					type="email"
					autocomplete="username"
					required
					defaultValue={form?.email ?? ''}
				/>

				<label for="password">Password, at least {data.minPassword} characters</label>
				<input
					id="password"
					name="password"
					type="password"
					autocomplete="new-password"
					minlength={data.minPassword}
					required
				/>

				<label for="confirm">The same again</label>
				<input
					id="confirm"
					name="confirm"
					type="password"
					autocomplete="new-password"
					minlength={data.minPassword}
					required
				/>

				<button type="submit" disabled={submitting}>
					{submitting ? 'Making your account…' : 'Make my account'}
				</button>
			</form>
		{/if}
	</div>
</main>

<style>
	main {
		display: grid;
		place-items: center;
		min-height: 100svh;
		padding: 1.5rem;
	}

	.card {
		width: 100%;
		max-width: 22rem;
	}

	h1 {
		margin: 0 0 0.75rem;
		font-size: 1.25rem;
		font-weight: 600;
		letter-spacing: -0.01em;
	}

	form {
		display: grid;
		gap: 0.4rem;
	}

	label {
		font-size: 0.8rem;
		color: var(--color-ink-muted);
	}

	label:not(:first-of-type) {
		margin-top: 0.75rem;
	}

	input {
		padding: 0.6rem 0.7rem;
		font: inherit;
		font-size: 0.95rem;
		color: var(--color-ink);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-hairline);
		border-radius: 6px;
	}

	button {
		margin-top: 1.25rem;
		padding: 0.6rem 1rem;
		font: inherit;
		font-size: 0.9rem;
		color: var(--color-surface-raised);
		background: var(--color-ink);
		border: 0;
		border-radius: 6px;
		cursor: pointer;
	}

	button:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.error {
		margin: 0 0 0.5rem;
		font-size: 0.85rem;
		color: #b3261e;
	}

	.notice {
		margin: 0 0 1.5rem;
		font-size: 0.875rem;
		line-height: 1.6;
		color: var(--color-ink-muted);
	}
</style>
