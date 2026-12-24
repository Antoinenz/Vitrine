<script lang="ts">
	import { enhance } from '$app/forms';
	import Modal from './Modal.svelte';
	import { humanSize } from '$lib/human-size';

	/**
	 * Photographs and videos that arrived and could not be turned into anything to show.
	 *
	 * They have no picture, so they have no place in the grid. This is where they
	 * are, with the reason, and the two things that can be done about it.
	 */
	let {
		open,
		failed,
		onClose
	}: {
		open: boolean;
		failed: { id: string; name: string; bytes: number; error: string }[];
		onClose: () => void;
	} = $props();
</script>

<Modal open={open && failed.length > 0} {onClose} title="Couldn’t be processed">
	<p class="hint">
		The files are here and undamaged by this. Try again if the reason looks temporary; otherwise
		export a JPEG, or an MP4 for a video, and upload that.
	</p>
	<ul>
		{#each failed as photo (photo.id)}
			<li>
				<div class="what">
					<span class="name">{photo.name}</span>
					<span class="hint">{humanSize(photo.bytes)}</span>
					<p class="error">{photo.error || 'No reason was recorded.'}</p>
				</div>
				<form method="POST" action="?/retry" use:enhance>
					<input type="hidden" name="photoId" value={photo.id} />
					<button type="submit" aria-label="Try {photo.name} again">Try again</button>
				</form>
				<form method="POST" action="?/trashPhotos" use:enhance>
					<input type="hidden" name="ids" value={photo.id} />
					<button type="submit" aria-label="Move {photo.name} to trash">Move to trash</button>
				</form>
			</li>
		{/each}
	</ul>
</Modal>

<style>
	ul {
		list-style: none;
		margin: 1rem 0 0;
		padding: 0;
	}

	li {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		padding: 0.8rem 0;
		border-top: 1px solid var(--color-hairline);
	}

	.what {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.name {
		font-size: 0.9rem;
	}

	.hint {
		margin: 0;
		font-size: 0.78rem;
		color: var(--color-ink-subtle);
	}

	.error {
		margin: 0.2rem 0 0;
		font-size: 0.8rem;
		color: #b3261e;
	}

	button {
		font: inherit;
		font-size: 0.8rem;
		padding: 0.3rem 0.7rem;
		border: 1px solid var(--color-hairline);
		background: none;
		color: var(--color-ink-muted);
		white-space: nowrap;
		cursor: pointer;
	}

	button:hover {
		background: var(--color-surface-sunken);
		color: var(--color-ink);
	}
</style>
