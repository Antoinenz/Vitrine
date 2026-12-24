<script lang="ts">
	import { enhance } from '$app/forms';
	import { INVITED_ROLES, roleLabel, type Role } from '$lib/roles';

	/** Who else may work on the gallery. Only the owner sees this. */
	let {
		accounts,
		invites,
		link
	}: {
		accounts: { id: string; email: string; role: Role }[];
		invites: { id: string; role: Role; expiresAt: Date }[];
		/** The invitation just made, which cannot be shown again. */
		link?: string;
	} = $props();

	let removing = $state<string | null>(null);
	let copied = $state(false);
	let linkEl = $state<HTMLInputElement>();

	async function copy() {
		linkEl?.select();
		// Missing over plain HTTP, where it is at least selected now.
		await navigator.clipboard?.writeText(link!).then(
			() => (copied = true),
			() => undefined
		);
	}

	const until = (when: Date) =>
		when.toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
</script>

<ul>
	{#each accounts as person (person.id)}
		<li>
			<span class="who">{person.email}</span>
			{#if person.role === 'owner'}
				<span class="hint">{roleLabel(person.role)}</span>
			{:else if removing === person.id}
				<form method="POST" action="?/removePerson" use:enhance>
					<input type="hidden" name="id" value={person.id} />
					<span class="hint">What they added stays.</span>
					<button type="button" onclick={() => (removing = null)}>Keep</button>
					<button type="submit" class="danger">Remove</button>
				</form>
			{:else}
				<form
					method="POST"
					action="?/changeRole"
					use:enhance={() =>
						({ update }) =>
							update({ reset: false })}
				>
					<input type="hidden" name="id" value={person.id} />
					<select
						name="role"
						aria-label="What {person.email} may do"
						value={person.role}
						onchange={(e) => e.currentTarget.form?.requestSubmit()}
					>
						{#each INVITED_ROLES as role (role.id)}
							<option value={role.id}>{role.label}</option>
						{/each}
					</select>
					<noscript><button type="submit">Save</button></noscript>
				</form>
				<button
					type="button"
					aria-label="Remove {person.email}"
					onclick={() => (removing = person.id)}>Remove…</button
				>
			{/if}
		</li>
	{/each}
	{#each invites as invite (invite.id)}
		<li>
			<span class="who hint">Invited as {roleLabel(invite.role).toLowerCase()}</span>
			<span class="hint">until {until(invite.expiresAt)}</span>
			<form method="POST" action="?/withdrawInvite" use:enhance>
				<input type="hidden" name="id" value={invite.id} />
				<button type="submit">Withdraw</button>
			</form>
		</li>
	{/each}
</ul>

{#if link}
	<div class="link" role="status">
		<label for="invite-link">Send them this link. It works once, and is not shown again.</label>
		<div class="copy">
			<input
				id="invite-link"
				bind:this={linkEl}
				value={link}
				readonly
				onfocus={(e) => e.currentTarget.select()}
			/>
			<button type="button" onclick={copy}>{copied ? 'Copied' : 'Copy'}</button>
		</div>
	</div>
{/if}

<form
	class="invite"
	method="POST"
	action="?/invite"
	use:enhance={() => {
		copied = false;
		return ({ update }) => update({ reset: false });
	}}
>
	<fieldset>
		<legend>Invite somebody as</legend>
		{#each INVITED_ROLES as role, i (role.id)}
			<label class="choice">
				<input type="radio" name="role" value={role.id} checked={i === 0} />
				<span>
					{role.label}
					<span class="hint">{role.may}</span>
				</span>
			</label>
		{/each}
	</fieldset>
	<button type="submit" class="primary">Make an invitation</button>
</form>

<style>
	ul {
		list-style: none;
		margin: 0 0 1.25rem;
		padding: 0;
	}

	li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.75rem;
		min-height: 3rem;
		padding: 0.4rem 0;
		border-top: 1px solid var(--color-hairline);
		font-size: 0.9rem;
	}

	li:last-child {
		border-bottom: 1px solid var(--color-hairline);
	}

	.who {
		flex: 1 1 12rem;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	li form {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	.hint {
		font-size: 0.75rem;
		color: var(--color-ink-subtle);
	}

	.who.hint {
		font-size: 0.9rem;
	}

	select,
	.copy input {
		font: inherit;
		font-size: 0.85rem;
		padding: 0.35rem 0.5rem;
		border: 1px solid var(--color-hairline);
		background: var(--color-surface);
		color: var(--color-ink);
	}

	button {
		font: inherit;
		font-size: 0.8rem;
		padding: 0.35rem 0.7rem;
		border: 1px solid var(--color-hairline);
		background: none;
		color: var(--color-ink-muted);
		cursor: pointer;
	}

	button:hover {
		background: var(--color-surface-sunken);
		color: var(--color-ink);
	}

	.danger {
		border-color: #b3261e;
		color: #b3261e;
	}

	.primary {
		font-size: 0.85rem;
		padding: 0.45rem 0.9rem;
		border-color: var(--color-ink);
		background: var(--color-ink);
		color: var(--color-surface-raised);
	}

	.primary:hover {
		background: var(--color-ink-muted);
		color: var(--color-surface-raised);
	}

	.link {
		margin-bottom: 1.5rem;
		padding: 0.9rem;
		background: var(--color-surface-sunken);
	}

	.link label {
		display: block;
		margin-bottom: 0.5rem;
		font-size: 0.85rem;
	}

	.copy {
		display: flex;
		gap: 0.5rem;
	}

	.copy input {
		flex: 1;
		min-width: 0;
	}

	fieldset {
		margin: 0 0 1rem;
		padding: 0;
		border: 0;
	}

	legend {
		margin-bottom: 0.5rem;
		padding: 0;
		font-size: 0.8rem;
		color: var(--color-ink-muted);
	}

	.choice {
		display: flex;
		gap: 0.6rem;
		margin-bottom: 0.5rem;
		font-size: 0.9rem;
	}

	.choice .hint {
		display: block;
	}
</style>
