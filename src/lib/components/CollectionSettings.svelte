<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import Modal from './Modal.svelte';
	import { VISIBILITY_OPTIONS } from '$lib/visibility';
	import type { MetadataField, Visibility } from '$lib/server/db/schema';

	/**
	 * Everything about a collection that is not a photograph.
	 *
	 * It used to be a page of its own, in an address made of an id, reached by a
	 * link called Properties. This is the same form where the collection is.
	 *
	 * One form and one Save, the share password included. A password with a button
	 * to itself was easy to type and then lose by pressing the other one.
	 */
	let {
		open,
		collection,
		owner,
		photoCount,
		onClose
	}: {
		open: boolean;
		collection: {
			title: string;
			slug: string;
			description: string;
			visibility: Visibility;
			downloadsEnabled: boolean;
			zipEnabled: boolean;
		};
		owner: {
			datedAt: string;
			stripExifOnDownload: boolean;
			metadataFields: MetadataField[];
			allMetadataFields: readonly MetadataField[];
			hasPassword: boolean;
			watermark: boolean;
			/** Whether there is one to put on anything. */
			hasWatermark: boolean;
			trashRetentionDays: number;
		};
		photoCount: number;
		onClose: () => void;
	} = $props();

	const FIELD_LABELS: Record<MetadataField, string> = {
		camera: 'Camera',
		lens: 'Lens',
		focalLength: 'Focal length',
		aperture: 'Aperture',
		shutterSpeed: 'Shutter speed',
		iso: 'ISO',
		takenAt: 'Date taken',
		location: 'Location'
	};

	let busy = $state(false);
	let message = $state('');
	let confirming = $state(false);

	// One dialog is opened many times, and must not remember how it was left.
	$effect(() => {
		if (open) return;
		message = '';
		confirming = false;
	});
</script>

<Modal {open} {onClose} title="Collection settings">
	<!--
		Made afresh each time it is opened, so that Cancel really does throw away
		what was typed. Kept in the page, the fields would still hold it.
	-->
	{#if open}
		<form
			class="settings"
			method="POST"
			action="?/settings"
			use:enhance={() => {
				busy = true;
				return async ({ result, update }) => {
					// Not reset, which would show the old values for the moment before the
					// dialog closes.
					await update({ reset: false });
					busy = false;
					if (result.type === 'failure') message = String(result.data?.message ?? '');
					else if (result.type !== 'error') onClose();
				};
			}}
		>
			{#if message}
				<p class="error" role="alert">{message}</p>
			{/if}

			<div class="row">
				<label for="title">Title</label>
				<input id="title" name="title" value={collection.title} required maxlength="200" />
			</div>

			<div class="row">
				<label for="description">Description</label>
				<textarea id="description" name="description" rows="3" maxlength="2000"
					>{collection.description}</textarea
				>
			</div>

			<div class="pair">
				<div class="row">
					<label for="slug">Address</label>
					<div class="slug">
						<span>/c/</span><input id="slug" name="slug" value={collection.slug} />
					</div>
					<p class="hint">Changing this breaks links you have already shared.</p>
				</div>

				<div class="row">
					<label for="datedAt">Date</label>
					<input id="datedAt" name="datedAt" type="date" value={owner.datedAt} />
					<p class="hint">
						Decides its place on your page. Empty means when the photographs were taken.
					</p>
				</div>
			</div>

			<fieldset>
				<legend>Who can see it</legend>
				{#each VISIBILITY_OPTIONS as option (option.value)}
					<label class="choice">
						<input
							type="radio"
							name="visibility"
							value={option.value}
							checked={collection.visibility === option.value}
						/>
						<span>
							{option.label}
							<span class="hint">{option.hint}</span>
						</span>
					</label>
				{/each}
			</fieldset>

			<div class="row">
				<label for="password">Share password</label>
				<!--
					Shown as it is typed. It is made up to be passed on to somebody, and
					hiding it only means sending them a typing mistake. It also stops the
					browser from offering to fill in the artist's own.
				-->
				<input
					id="password"
					name="password"
					type="text"
					minlength="6"
					autocomplete="off"
					autocapitalize="off"
					spellcheck="false"
					placeholder={owner.hasPassword ? 'Unchanged' : 'None'}
				/>
				<p class="hint">
					{#if owner.hasPassword}
						Visitors need the password to look inside. Changing it signs out everyone who has used
						the old one.
					{:else}
						Visitors would need it to look inside, whichever of the above is chosen.
					{/if}
				</p>
				{#if owner.hasPassword}
					<label class="choice">
						<input type="checkbox" name="clearPassword" />
						<span>Remove the password</span>
					</label>
				{/if}
			</div>

			<fieldset>
				<legend>Downloads</legend>
				<label class="choice">
					<input type="checkbox" name="downloadsEnabled" checked={collection.downloadsEnabled} />
					<span>Photographs, one at a time</span>
				</label>
				<label class="choice">
					<input type="checkbox" name="zipEnabled" checked={collection.zipEnabled} />
					<span>The whole collection, as a ZIP</span>
				</label>
				<label class="choice">
					<input type="checkbox" name="stripExifOnDownload" checked={owner.stripExifOnDownload} />
					<span>
						Remove metadata from what is downloaded
						<span class="hint">
							Makes a new high-quality JPEG, so it is no longer the exact file you uploaded.
						</span>
					</span>
				</label>
			</fieldset>

			<fieldset>
				<legend>Watermark</legend>
				<label class="choice">
					<input type="checkbox" name="watermark" checked={owner.watermark} />
					<span>
						Put your watermark on these photographs
						<span class="hint">
							{#if owner.hasWatermark}
								On what visitors download too, which makes a new high-quality JPEG. The originals
								are not changed.
							{:else}
								You have not made one yet. That is done in the
								<a href="{resolve('/settings')}#watermark">site settings</a>.
							{/if}
						</span>
					</span>
				</label>
			</fieldset>

			<fieldset>
				<legend>Details shown with a photograph</legend>
				<p class="hint">What is not ticked is never sent to a visitor, not merely hidden.</p>
				<div class="fields">
					{#each owner.allMetadataFields as field (field)}
						<label class="choice">
							<input
								type="checkbox"
								name="metadataFields"
								value={field}
								checked={owner.metadataFields.includes(field)}
							/>
							<span>
								{FIELD_LABELS[field]}
								{#if field === 'location'}
									<span class="hint warn">Shows where it was taken.</span>
								{/if}
							</span>
						</label>
					{/each}
				</div>
			</fieldset>

			<div class="actions">
				<button type="button" class="ghost" onclick={onClose}>Cancel</button>
				<button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
			</div>
		</form>

		<!-- A form of its own, because forms cannot be put inside one another. -->
		<form class="trash" method="POST" action="?/trash" use:enhance>
			{#if confirming}
				<p class="hint">
					<strong>{collection.title}</strong> and its
					{photoCount}
					{photoCount === 1 ? 'photograph' : 'photographs'} will go to the trash. Nothing is deleted until
					you empty it, or {owner.trashRetentionDays} days pass.
				</p>
				<button type="button" class="ghost" onclick={() => (confirming = false)}>Keep it</button>
				<button type="submit" class="danger">Move to trash</button>
			{:else}
				<button type="button" class="ghost danger-text" onclick={() => (confirming = true)}>
					Move this collection to the trash…
				</button>
			{/if}
		</form>
	{/if}
</Modal>

<style>
	.row,
	fieldset {
		margin: 0 0 1.25rem;
	}

	fieldset {
		border: 0;
		padding: 0;
	}

	.row > label,
	legend {
		display: block;
		margin-bottom: 0.35rem;
		padding: 0;
		font-size: 0.8rem;
		color: var(--color-ink-muted);
	}

	.pair {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
		gap: 0 1rem;
	}

	input,
	textarea {
		width: 100%;
		font: inherit;
		padding: 0.5rem 0.6rem;
		border: 1px solid var(--color-hairline);
		background: var(--color-surface);
		color: var(--color-ink);
	}

	input:focus-visible,
	textarea:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 1px;
	}

	textarea {
		resize: vertical;
	}

	.slug {
		display: flex;
		align-items: center;
		gap: 0.3rem;
	}

	.slug span {
		font-size: 0.9rem;
		color: var(--color-ink-subtle);
	}

	.choice {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		margin-top: 0.45rem;
		font-size: 0.9rem;
		color: var(--color-ink);
	}

	.choice input {
		width: auto;
		flex: none;
		margin-top: 0.2rem;
	}

	.fields {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
		gap: 0 1rem;
	}

	.hint {
		display: block;
		margin: 0.25rem 0 0;
		font-size: 0.75rem;
		line-height: 1.5;
		color: var(--color-ink-subtle);
	}

	.warn {
		color: #8a5a00;
	}

	.error {
		margin: 0 0 1rem;
		font-size: 0.85rem;
		color: #b3261e;
	}

	/* Kept in reach, because the form is taller than most windows. */
	.actions {
		position: sticky;
		bottom: -1.25rem;
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
		margin: 0 -1.25rem;
		padding: 0.9rem 1.25rem;
		border-top: 1px solid var(--color-hairline);
		background: var(--color-surface-raised);
	}

	.trash {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 0.5rem;
		margin: 0 -1.25rem -1.25rem;
		padding: 0.9rem 1.25rem;
		border-top: 1px solid var(--color-hairline);
	}

	.trash .hint {
		flex: 1 1 100%;
		margin: 0 0 0.35rem;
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

	.danger {
		border-color: #b3261e;
		background: #b3261e;
	}

	.danger-text {
		margin-right: auto;
		border-color: transparent;
		padding-left: 0;
	}

	.danger-text:hover {
		background: none;
		color: #b3261e;
	}
</style>
