<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import {
		MARK_OPACITY,
		MARK_POSITIONS,
		MARK_SIZE,
		placements,
		type MarkPosition
	} from '$lib/watermark';
	import { drawWords, loadPicture, readPicture } from '$lib/watermark-picture';

	/**
	 * The watermark: what it is, where it goes, and what it will look like.
	 *
	 * Which collections carry it is decided in each collection's settings. Making it
	 * here changes nothing that visitors see until one of them asks for it.
	 */
	let {
		watermark,
		suggestion
	}: {
		watermark: {
			text: string;
			image: string;
			position: MarkPosition;
			size: number;
			opacity: number;
		} | null;
		/** Offered to somebody who has none yet: the artist's name. */
		suggestion: string;
	} = $props();

	const POSITIONS: Record<MarkPosition, string> = {
		'bottom-right': 'Bottom right',
		'bottom-left': 'Bottom left',
		centre: 'In the middle',
		tiled: 'Repeated all over'
	};

	/**
	 * Only where the form starts. What the artist has changed since is theirs, and
	 * the page fetches its data again while photographs are being marked.
	 */
	const saved = untrack(() => watermark);
	let kind = $state<'words' | 'picture'>(saved && !saved.text ? 'picture' : 'words');
	let words = $state(saved ? saved.text : untrack(() => suggestion));
	let position = $state<MarkPosition>(saved?.position ?? 'bottom-right');
	let size = $state(saved?.size ?? MARK_SIZE.default);
	let opacity = $state(saved?.opacity ?? MARK_OPACITY.default);

	let chosen = $state.raw<HTMLCanvasElement | null>(null);
	/** Chosen just now, rather than the one that is stored already. */
	let fresh = $state(false);
	let problem = $state('');
	let busy = $state(false);

	/** The stored picture, for when a picture is what is stored. */
	$effect(() => {
		if (!saved || saved.text) return;
		loadPicture(saved.image).then(
			(image) => (chosen ??= image),
			() => {}
		);
	});

	let preview = $state<HTMLCanvasElement>();
	const mark = $derived.by(() => {
		if (kind === 'picture') return chosen;
		// Drawing needs a browser, and the preview is what says there is one.
		if (!preview || !words.trim()) return null;
		return drawWords(words.trim(), getComputedStyle(preview).fontFamily);
	});

	/** A photograph's worth of light and dark, because it has to show on both. */
	$effect(() => {
		const on = preview?.getContext('2d');
		if (!preview || !on) return;
		const { width, height } = preview;

		const sky = on.createLinearGradient(0, 0, width * 0.3, height);
		sky.addColorStop(0, '#dfe5ea');
		sky.addColorStop(0.55, '#8d9aa3');
		sky.addColorStop(0.56, '#4c5650');
		sky.addColorStop(1, '#1d221f');
		on.globalAlpha = 1;
		on.fillStyle = sky;
		on.fillRect(0, 0, width, height);
		if (!mark) return;

		on.globalAlpha = opacity / 100;
		for (const at of placements({ width, height }, mark.width / mark.height, { position, size })) {
			on.save();
			on.translate(at.x, at.y);
			on.rotate((-at.tilt * Math.PI) / 180);
			on.drawImage(mark, -at.width / 2, -at.height / 2, at.width, at.height);
			on.restore();
		}
	});

	async function choose(event: Event & { currentTarget: HTMLInputElement }) {
		const file = event.currentTarget.files?.[0];
		if (!file) return;
		problem = '';
		try {
			chosen = await readPicture(file);
			fresh = true;
		} catch {
			problem = 'That file could not be read as a picture.';
		}
	}

	const send: SubmitFunction = ({ formData, cancel, action }) => {
		problem = '';
		if (action.search === '?/watermark') {
			if (!mark) {
				problem = kind === 'words' ? 'Type some words first.' : 'Choose a picture first.';
				cancel();
				return;
			}
			formData.set('text', kind === 'words' ? words.trim() : '');
			// Left out when it is what is stored already. Moving the words should not
			// also draw them again, in whatever font this browser happens to have.
			const changed =
				kind === 'words' ? words.trim() !== watermark?.text : fresh || watermark?.text !== '';
			if (changed) formData.set('image', mark.toDataURL('image/png'));
		}

		busy = true;
		return async ({ result, update }) => {
			await update({ reset: false });
			busy = false;
			if (result.type === 'success') fresh = false;
		};
	};
</script>

<form method="POST" action="?/watermark" use:enhance={send}>
	{#if problem}
		<p class="error" role="alert">{problem}</p>
	{/if}

	<canvas bind:this={preview} width="960" height="640" aria-label="Preview of the watermark"
	></canvas>

	<div class="kinds">
		<label><input type="radio" bind:group={kind} value="words" /> Words</label>
		<label><input type="radio" bind:group={kind} value="picture" /> A picture</label>
	</div>

	{#if kind === 'words'}
		<div class="row">
			<label for="mark-words">Words</label>
			<input id="mark-words" bind:value={words} maxlength="120" placeholder="© Your name" />
		</div>
	{:else}
		<div class="row">
			<label for="mark-picture">Picture</label>
			<input
				id="mark-picture"
				type="file"
				accept="image/png,image/webp,image/svg+xml"
				onchange={choose}
			/>
			<p class="hint">A logo or a signature, with a see-through background. PNG, WebP or SVG.</p>
		</div>
	{/if}

	<div class="looks">
		<div class="row">
			<label for="mark-position">Where</label>
			<select id="mark-position" name="position" bind:value={position}>
				{#each MARK_POSITIONS as value (value)}
					<option {value}>{POSITIONS[value]}</option>
				{/each}
			</select>
		</div>
		<div class="row">
			<label for="mark-size">Size</label>
			<input
				id="mark-size"
				name="size"
				type="range"
				min={MARK_SIZE.min}
				max={MARK_SIZE.max}
				bind:value={size}
			/>
		</div>
		<div class="row">
			<label for="mark-opacity">Strength</label>
			<input
				id="mark-opacity"
				name="opacity"
				type="range"
				min={MARK_OPACITY.min}
				max={MARK_OPACITY.max}
				bind:value={opacity}
			/>
		</div>
	</div>

	<div class="actions">
		<button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save watermark'}</button>
		{#if watermark}
			<button type="submit" class="ghost" formaction="?/removeWatermark" disabled={busy}>
				Remove it
			</button>
		{/if}
	</div>
</form>

<style>
	canvas {
		display: block;
		/* Small enough to be in sight together with what changes it. */
		width: min(100%, 27rem);
		height: auto;
		margin-bottom: 1.1rem;
		/* The face it is drawn with, read back by the drawing. */
		font-family: var(--font-sans, sans-serif);
	}

	.kinds {
		display: flex;
		gap: 1.25rem;
		margin-bottom: 1rem;
		font-size: 0.9rem;
	}

	.kinds label {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}

	.row {
		margin-bottom: 1.1rem;
	}

	.row label {
		display: block;
		margin-bottom: 0.35rem;
		font-size: 0.8rem;
		color: var(--color-ink-muted);
	}

	.looks {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
		gap: 0 1.25rem;
	}

	#mark-words,
	#mark-picture,
	select {
		width: 100%;
		font: inherit;
		padding: 0.5rem 0.6rem;
		border: 1px solid var(--color-hairline);
		background: var(--color-surface);
		color: var(--color-ink);
	}

	input[type='range'] {
		width: 100%;
		margin: 0.6rem 0 0;
		accent-color: var(--color-ink);
	}

	input:focus-visible,
	select:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 1px;
	}

	.hint {
		margin: 0.3rem 0 0;
		font-size: 0.75rem;
		color: var(--color-ink-subtle);
	}

	.error {
		margin: 0 0 0.9rem;
		font-size: 0.8rem;
		color: #b3261e;
	}

	.actions {
		display: flex;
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
