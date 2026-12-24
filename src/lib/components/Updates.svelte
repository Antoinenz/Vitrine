<script lang="ts">
	import { onMount } from 'svelte';
	import type { UpdateStatus } from '$lib/server/updates';

	/**
	 * What version this is, and the button that changes it for a newer one.
	 *
	 * The server goes away in the middle of that. So this goes on asking until
	 * something answers with the new version, and takes no answer to mean "not yet"
	 * rather than "broken".
	 */
	let status = $state.raw<UpdateStatus | null>(null);
	/** The version being changed to, from the button until the page starts again. */
	let target = $state<string | null>(null);
	let problem = $state('');
	let looking = $state(true);
	/** Since when nothing has answered, which it should again within a few minutes. */
	let silentSince = 0;

	const PATIENCE_MS = 5 * 60 * 1000;
	const problemShown = $derived(problem || status?.problem || '');

	const read = async (again = false): Promise<UpdateStatus | null> => {
		try {
			const answer = await fetch(`/api/updates${again ? '?again' : ''}`, {
				signal: AbortSignal.timeout(20_000)
			});
			return answer.ok ? await answer.json() : null;
		} catch {
			return null;
		}
	};

	async function look(again = false) {
		looking = true;
		problem = '';
		const answer = await read(again);
		looking = false;
		if (!answer) {
			problem = 'The server did not answer.';
			return;
		}
		status = answer;
		// Begun in another tab, or before this page was loaded again.
		if (answer.phase !== 'idle' && answer.available) target = answer.available.version;
	}

	onMount(() => void look());

	async function update() {
		if (!status?.available) return;
		problem = '';
		const wanted = status.available.version;
		try {
			const answer = await fetch('/api/updates', { method: 'POST' });
			const body = await answer.json();
			if (!answer.ok) {
				problem = body.message ?? 'The update could not be started.';
				return;
			}
			status = body;
			target = wanted;
		} catch {
			problem = 'The server did not answer.';
		}
	}

	$effect(() => {
		if (!target) return;
		const wanted = target;
		let stopped = false;
		silentSince = 0;

		const ask = async () => {
			const answer = await read();
			if (stopped) return;
			if (!answer) {
				silentSince ||= Date.now();
				if (Date.now() - silentSince > PATIENCE_MS) {
					problem = 'The server has not come back. Its log will say why.';
					target = null;
				}
				return;
			}
			silentSince = 0;
			// The page is still the old version's, so it is fetched afresh.
			if (answer.version === wanted) return location.reload();
			status = answer;
			if (answer.phase === 'idle') target = null;
		};
		const timer = setInterval(() => void ask(), 1000);
		return () => {
			stopped = true;
			clearInterval(timer);
		};
	});

	const doing = $derived.by(() => {
		if (status?.phase === 'downloading') {
			return `Downloading ${target}: ${Math.round(status.progress * 100)}%`;
		}
		if (status?.phase === 'unpacking') return `Unpacking ${target}…`;
		return `Restarting into ${target}. The gallery is away for a few seconds.`;
	});
</script>

{#if problemShown && !target}
	<p class="error" role="alert">{problemShown}</p>
{/if}

{#if target}
	<p role="status">{doing}</p>
{:else if status}
	<p>
		This is version {status.version}.
		{#if status.available}
			<strong>{status.available.version} is out.</strong>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- another site -->
			<a href={status.available.page} target="_blank" rel="noopener">What’s new ↗</a>
		{:else if status.unreachable}
			Whether there is a newer one could not be found out.
		{:else if !status.obstacle}
			It is the newest.
		{/if}
	</p>

	{#if status.available && !status.obstacle}
		<button type="button" onclick={update}>Update to {status.available.version}</button>
		<p class="hint">
			Your photographs and settings stay as they are. The gallery is away for a few seconds, and if
			the new version does not work, this one comes back by itself.
		</p>
	{:else}
		{#if status.obstacle}
			<p class="hint">
				It cannot be updated from here. {status.obstacle}
			</p>
		{/if}
		<button type="button" class="ghost" onclick={() => look(true)} disabled={looking}>
			{looking ? 'Looking…' : 'Look again'}
		</button>
	{/if}
{:else if looking}
	<p class="hint" role="status">Looking for a newer version…</p>
{/if}

<style>
	p {
		margin: 0 0 0.9rem;
		font-size: 0.9rem;
	}

	a {
		color: var(--color-ink-muted);
	}

	.hint {
		font-size: 0.75rem;
		color: var(--color-ink-subtle);
		text-wrap: pretty;
	}

	button + .hint {
		margin-top: 0.6rem;
	}

	.error {
		font-size: 0.8rem;
		color: #b3261e;
		overflow-wrap: anywhere;
	}

	button {
		font: inherit;
		font-size: 0.85rem;
		padding: 0.45rem 0.9rem;
		border: 1px solid var(--color-ink);
		background: var(--color-ink);
		color: var(--color-surface-raised);
		cursor: pointer;
	}

	.ghost {
		border-color: var(--color-hairline);
		background: none;
		color: var(--color-ink-muted);
	}

	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
</style>
