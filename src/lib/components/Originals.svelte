<script lang="ts">
	import { enhance } from '$app/forms';

	/** Where the uploaded files are, and the buttons that move them. */
	let {
		bucket,
		here,
		away,
		moving,
		problem
	}: {
		bucket: string;
		here: number;
		away: number;
		moving: 'away' | 'back' | null;
		problem: string | null;
	} = $props();

	const files = (n: number) => `${n} ${n === 1 ? 'original' : 'originals'}`;
</script>

{#if problem}
	<p class="error" role="alert">
		That stopped part way. {problem}. Nothing is lost: what was moved is where it was going, and the
		rest is where it was.
	</p>
{/if}

<p role="status">
	{#if moving === 'away'}
		Moving to {bucket}: {files(here)} to go.
	{:else if moving === 'back'}
		Bringing back from {bucket}: {files(away)} to go.
	{:else if here === 0 && away === 0}
		New originals go to the bucket {bucket}.
	{:else if here === 0}
		{away === 1 ? 'Your original is' : `All ${away} originals are`} in the bucket {bucket}.
	{:else if away === 0}
		{here === 1 ? 'Your original is' : `All ${here} originals are`} on this server.
	{:else}
		{files(away)} in the bucket {bucket}, and {here} on this server.
	{/if}
</p>

<form method="POST" action="?/moveOriginals" use:enhance>
	{#if moving}
		<button name="to" value="">Stop</button>
	{:else}
		{#if here > 0}<button name="to" value="away">Move {files(here)} to the bucket</button>{/if}
		{#if away > 0}<button name="to" value="back">Bring {files(away)} back</button>{/if}
	{/if}
</form>

<p class="hint">
	An original leaves this server once the bucket has confirmed that it has all of it. Bringing them
	back leaves the bucket as it is. What visitors see is always kept on this server.
</p>

<style>
	p {
		margin: 0 0 0.9rem;
		font-size: 0.9rem;
	}

	form {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	.hint {
		margin: 0.9rem 0 0;
		font-size: 0.75rem;
		color: var(--color-ink-subtle);
		text-wrap: pretty;
	}

	.error {
		font-size: 0.8rem;
		color: #b3261e;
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
</style>
