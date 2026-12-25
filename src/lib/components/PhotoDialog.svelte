<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import Modal from './Modal.svelte';
	import { ALT_LENGTH, CAPTION_LENGTH } from '$lib/caption';
	import { humanSize } from '$lib/human-size';
	import { refreshPage } from '$lib/refresh-page';
	import type { OwnerPhoto } from '$lib/server/photo-store';
	import type { PhotoView } from '$lib/server/photos';

	/** The words that go with one photograph. */
	let {
		slug,
		photo,
		own,
		onClose
	}: {
		/** Of the collection it is in. */
		slug: string;
		/** Open for as long as there is one. */
		photo: PhotoView | undefined;
		own: OwnerPhoto | undefined;
		onClose: () => void;
	} = $props();

	let message = $state('');
	let busy = $state(false);

	$effect(() => {
		if (!photo) message = '';
	});
</script>

<Modal open={!!(photo && own)} {onClose} title="Caption">
	{#if photo && own}
		{#key photo.id}
			<form
				method="POST"
				action="{resolve('/c/[slug]', { slug })}?/describe"
				use:enhance={() => {
					busy = true;
					return async ({ result, update }) => {
						if (result.type === 'success') {
							await refreshPage();
							onClose();
						} else if (result.type === 'failure') {
							message = String(result.data?.message ?? '');
						} else {
							await update({ reset: false });
						}
						busy = false;
					};
				}}
			>
				<input type="hidden" name="photoId" value={photo.id} />

				<div class="which">
					<img src={photo.thumbSrc} alt="" />
					<p>
						<span class="name">{own.name}</span>
						<span class="hint">{humanSize(own.bytes)}</span>
					</p>
				</div>

				{#if message}
					<p class="error" role="alert">{message}</p>
				{/if}

				<label for="caption">Caption</label>
				<!-- svelte-ignore a11y_autofocus -->
				<textarea
					id="caption"
					name="caption"
					rows="6"
					value={photo.caption}
					maxlength={CAPTION_LENGTH}
					autofocus
					onkeydown={(event) => {
						if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
						event.preventDefault();
						event.currentTarget.form?.requestSubmit();
					}}></textarea>
				<p class="hint">
					The first line is shown in the grid, and all of it under the open
					{photo.video ? 'video' : 'photograph'}.
				</p>

				<label for="altText">Description for screen readers</label>
				<input id="altText" name="altText" value={own.altText} maxlength={ALT_LENGTH} />
				<p class="hint">What is in the picture, for someone who cannot see it. Not shown.</p>

				<div class="actions">
					<button type="button" class="ghost" onclick={onClose}>Cancel</button>
					<button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
				</div>
			</form>
		{/key}
	{/if}
</Modal>

<style>
	.which {
		display: flex;
		align-items: center;
		gap: 0.9rem;
		margin-bottom: 1.25rem;
	}

	.which img {
		max-width: 5rem;
		max-height: 4rem;
	}

	.which p {
		margin: 0;
		min-width: 0;
	}

	.name {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.9rem;
	}

	label {
		display: block;
		margin-bottom: 0.35rem;
		font-size: 0.8rem;
		color: var(--color-ink-muted);
	}

	input,
	textarea {
		display: block;
		width: 100%;
		font: inherit;
		padding: 0.5rem 0.6rem;
		border: 1px solid var(--color-hairline);
		background: var(--color-surface);
		color: var(--color-ink);
	}

	textarea {
		resize: vertical;
		line-height: 1.5;
	}

	input:focus-visible,
	textarea:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 1px;
	}

	p.hint {
		margin: 0.25rem 0 1.1rem;
	}

	.hint {
		font-size: 0.75rem;
		color: var(--color-ink-subtle);
	}

	.error {
		margin: 0 0 1rem;
		font-size: 0.85rem;
		color: #b3261e;
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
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

	button:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.ghost {
		border-color: var(--color-hairline);
		background: none;
		color: var(--color-ink-muted);
	}

	.ghost:hover {
		background: var(--color-surface-sunken);
		color: var(--color-ink);
	}
</style>
