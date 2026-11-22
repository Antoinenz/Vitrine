<script lang="ts">
	/**
	 * The motion customiser: live sliders for how the gallery moves, docked along
	 * the bottom of the window like a browser's devtools.
	 *
	 * Every change applies on the next frame, and nothing is stored until Save.
	 * That split is the point of it. Tuning is trying things, and a visitor
	 * should never see the gallery mid-experiment, so the edits live only in this
	 * tab until the owner commits to them.
	 *
	 * Owner only, mounted by the root layout so it survives navigation: tuning a
	 * collection opening means clicking into a collection and back, repeatedly,
	 * with the panel open the whole time.
	 *
	 * Outside the photograph vocabulary by construction, like `OwnerBar`: nothing
	 * here may carry `data-photo`, `.stack`, `.layer` or `.card`.
	 */
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import {
		DEFAULTS,
		EASES,
		GROUPS,
		KEYS,
		SPECS,
		exportDefaults,
		type Ease,
		type MotionGroup,
		type MotionKey,
		type MotionValues
	} from '$lib/motion/tuning';
	import {
		applyMotion,
		loadMotion,
		motion,
		motionContext,
		motionDirty,
		savedMotion,
		setMotion,
		setMotionContext
	} from '$lib/motion/live.svelte';
	import { prefersReducedMotion } from '$lib/motion/gsap';

	const HEIGHT_KEY = 'vitrine:motion-panel-height';
	const TAB_KEY = 'vitrine:motion-panel-tab';
	const MIN_HEIGHT = 150;

	let tab = $state<MotionGroup>('cursor');
	let height = $state(280);
	let status = $state<'idle' | 'saving' | 'saved' | 'error'>('idle');
	let exported = $state<string | null>(null);
	let copied = $state(false);
	let reduced = $state(false);

	const dirty = $derived(motionDirty());
	const keys = $derived(KEYS.filter((key) => SPECS[key].group === tab));
	const group = $derived(GROUPS.find((g) => g.id === tab)!);

	/** Where each tab's motion can actually be seen, when that is not here. */
	const seenOn: Partial<Record<MotionGroup, { route: string; hint: string }>> = {
		cursor: { route: '/', hint: 'These act on the stacks on the gallery page.' },
		ambient: { route: '/', hint: 'These act on the stacks on the gallery page.' }
	};
	const elsewhere = $derived(
		seenOn[tab] && page.route.id !== seenOn[tab]!.route ? seenOn[tab]!.hint : null
	);

	onMount(() => {
		reduced = prefersReducedMotion();
		const storedHeight = Number(localStorage.getItem(HEIGHT_KEY));
		if (storedHeight >= MIN_HEIGHT) height = clampHeight(storedHeight);
		const storedTab = localStorage.getItem(TAB_KEY);
		if (GROUPS.some((g) => g.id === storedTab)) tab = storedTab as MotionGroup;

		// Leaves the shake preview off when the panel goes: a jiggling gallery
		// with no visible control to stop it would look like a bug.
		return () => setMotionContext({ jiggling: false, asVisitor: false });
	});

	/**
	 * Room under the page for the panel, so the last row of photographs can
	 * still be scrolled into view above it instead of hiding behind it.
	 */
	$effect(() => {
		document.body.style.paddingBottom = `${height}px`;
		return () => {
			document.body.style.paddingBottom = '';
		};
	});

	$effect(() => {
		localStorage.setItem(TAB_KEY, tab);
	});

	/** Unsaved tuning is easy to lose to a reload, and slow to redo. */
	$effect(() => {
		if (!dirty) return;
		const warn = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener('beforeunload', warn);
		return () => window.removeEventListener('beforeunload', warn);
	});

	function clampHeight(value: number) {
		return Math.round(Math.min(window.innerHeight * 0.7, Math.max(MIN_HEIGHT, value)));
	}

	/** The top edge drags, like devtools. */
	function startResize(event: PointerEvent) {
		const handle = event.currentTarget as HTMLElement;
		handle.setPointerCapture(event.pointerId);
		const startY = event.clientY;
		const startHeight = height;

		const move = (e: PointerEvent) => {
			height = clampHeight(startHeight + (startY - e.clientY));
		};
		const end = () => {
			handle.removeEventListener('pointermove', move);
			handle.removeEventListener('pointerup', end);
			handle.removeEventListener('pointercancel', end);
			localStorage.setItem(HEIGHT_KEY, String(height));
		};
		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', end);
		handle.addEventListener('pointercancel', end);
	}

	function onResizeKey(event: KeyboardEvent) {
		const step = event.shiftKey ? 60 : 20;
		if (event.key === 'ArrowUp') height = clampHeight(height + step);
		else if (event.key === 'ArrowDown') height = clampHeight(height - step);
		else return;
		event.preventDefault();
		localStorage.setItem(HEIGHT_KEY, String(height));
	}

	function setNumber(key: MotionKey, raw: string) {
		const spec = SPECS[key];
		if (spec.kind !== 'number') return;
		const value = Number(raw);
		if (raw.trim() === '' || !Number.isFinite(value)) return;
		setMotion(key, Math.min(spec.max, Math.max(spec.min, value)) as never);
		status = 'idle';
	}

	function setEase(key: MotionKey, value: string) {
		setMotion(key, value as Ease as never);
		status = 'idle';
	}

	function resetOne(key: MotionKey) {
		setMotion(key, DEFAULTS[key] as never);
		status = 'idle';
	}

	function resetAll() {
		applyMotion({ ...DEFAULTS });
		status = 'idle';
	}

	function discard() {
		applyMotion({ ...savedMotion });
		status = 'idle';
	}

	async function save() {
		status = 'saving';
		try {
			const response = await fetch('/api/motion', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ...motion })
			});
			if (!response.ok) throw new Error(String(response.status));
			loadMotion((await response.json()) as MotionValues);
			status = 'saved';
		} catch {
			status = 'error';
		}
	}

	async function copyExport() {
		if (!exported) return;
		try {
			await navigator.clipboard.writeText(exported);
			copied = true;
			setTimeout(() => (copied = false), 1600);
		} catch {
			// Clipboard refused (an insecure origin, or a denied permission): the
			// text is selectable in the box, so copying by hand still works.
		}
	}

	function close() {
		setMotionContext({ panelOpen: false });
	}
</script>

<section class="panel" style:height="{height}px" aria-label="Motion customiser">
	<!-- A button so it can be reached and driven from the keyboard: arrows
	     resize, Shift for bigger steps. -->
	<button
		type="button"
		class="resize"
		aria-label="Resize motion panel, {height} pixels tall. Use the arrow keys."
		onpointerdown={startResize}
		onkeydown={onResizeKey}
	></button>

	<header>
		<h2>Motion</h2>

		<div class="tabs" role="tablist" aria-label="Motion groups">
			{#each GROUPS as g (g.id)}
				<button
					type="button"
					role="tab"
					aria-selected={tab === g.id}
					class:active={tab === g.id}
					onclick={() => (tab = g.id)}
				>
					{g.label}
				</button>
			{/each}
		</div>

		<label class="switch" title="Lift the signed-in damping, to see what visitors see">
			<input
				type="checkbox"
				checked={motionContext.asVisitor}
				onchange={(e) => setMotionContext({ asVisitor: e.currentTarget.checked })}
			/>
			Preview as visitor
		</label>

		<div class="actions">
			<span class="status" aria-live="polite">
				{#if status === 'saving'}
					Saving…
				{:else if status === 'saved' && !dirty}
					Saved
				{:else if status === 'error'}
					Couldn't save
				{:else if dirty}
					Unsaved changes
				{/if}
			</span>
			<button type="button" onclick={() => (exported = exportDefaults({ ...motion }))}>
				Export
			</button>
			<button type="button" onclick={resetAll}>Reset all</button>
			<button type="button" onclick={discard} disabled={!dirty}>Discard</button>
			<button type="button" class="primary" onclick={save} disabled={!dirty || status === 'saving'}>
				Save
			</button>
			<button type="button" class="close" aria-label="Close motion panel" onclick={close}>
				<svg viewBox="0 0 16 16" aria-hidden="true"
					><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" /></svg
				>
			</button>
		</div>
	</header>

	<div class="body" role="tabpanel" aria-label={group.label}>
		<p class="blurb">
			{group.blurb}
			{#if elsewhere}<span class="hint">{elsewhere}</span>{/if}
			{#if reduced}
				<span class="hint">
					This device asks for reduced motion, so most of this won't play here — but saved values
					still reach visitors who haven't.
				</span>
			{/if}
		</p>

		{#if tab === 'management'}
			<label class="switch preview">
				<input
					type="checkbox"
					checked={motionContext.jiggling}
					onchange={(e) => setMotionContext({ jiggling: e.currentTarget.checked })}
				/>
				Preview the shake on the gallery page
			</label>
		{/if}

		<div class="controls">
			{#each keys as key (key)}
				{@const spec = SPECS[key]}
				{@const changed = motion[key] !== DEFAULTS[key]}
				<div class="control" class:changed>
					<div class="row">
						<label for="motion-{key}">{spec.label}</label>
						{#if spec.kind === 'number'}
							<span class="value">
								<input
									type="number"
									aria-label="{spec.label} value"
									min={spec.min}
									max={spec.max}
									step={spec.step}
									value={motion[key]}
									onchange={(e) => setNumber(key, e.currentTarget.value)}
								/>
								<span class="unit">{spec.unit}</span>
							</span>
						{/if}
						<button
							type="button"
							class="reset"
							title="Back to the default, {DEFAULTS[key]}{spec.kind === 'number' ? spec.unit : ''}"
							aria-label="Reset {spec.label}"
							disabled={!changed}
							onclick={() => resetOne(key)}
						>
							<svg viewBox="0 0 16 16" aria-hidden="true"
								><path
									d="M3.5 8a4.5 4.5 0 1 0 1.3-3.2M3.5 2.5v2.8h2.8"
									fill="none"
									stroke="currentColor"
									stroke-width="1.4"
								/></svg
							>
						</button>
					</div>

					{#if spec.kind === 'number'}
						<input
							id="motion-{key}"
							type="range"
							min={spec.min}
							max={spec.max}
							step={spec.step}
							value={motion[key]}
							oninput={(e) => setNumber(key, e.currentTarget.value)}
						/>
					{:else}
						<select
							id="motion-{key}"
							value={motion[key]}
							onchange={(e) => setEase(key, e.currentTarget.value)}
						>
							{#each EASES as ease (ease)}
								<option value={ease}>{ease}{ease === spec.default ? ' (default)' : ''}</option>
							{/each}
						</select>
					{/if}
					<p class="help">{spec.help}</p>
				</div>
			{/each}
		</div>
	</div>

	{#if exported}
		<div class="export" role="dialog" aria-label="Exported values">
			<p>
				These are the values on screen, written as defaults. Paste each into the matching
				<code>default:</code> in <code>src/lib/motion/tuning.ts</code> to ship them.
			</p>
			<textarea readonly rows="8" value={exported} onfocus={(e) => e.currentTarget.select()}
			></textarea>
			<div class="export-actions">
				<button type="button" class="primary" onclick={copyExport}>
					{copied ? 'Copied' : 'Copy'}
				</button>
				<button type="button" onclick={() => (exported = null)}>Done</button>
			</div>
		</div>
	{/if}
</section>

<style>
	/*
	 * Docked, full width, above the page and below dialogs. The flight overlay
	 * (z-index 9999) deliberately passes over it: a photograph in flight is the
	 * thing being tuned, and hiding part of it behind the controls would defeat
	 * that.
	 */
	.panel {
		position: fixed;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 900;
		display: flex;
		flex-direction: column;
		background: var(--color-surface-raised);
		border-top: 1px solid var(--color-hairline);
		box-shadow: 0 -8px 24px -16px rgb(28 25 23 / 0.35);
		font-size: 0.8rem;
		color: var(--color-ink);
	}

	.resize {
		appearance: none;
		border: none;
		padding: 0;
		background: none;
		position: absolute;
		top: -4px;
		left: 0;
		right: 0;
		height: 8px;
		cursor: ns-resize;
		touch-action: none;
	}

	.resize:focus-visible {
		outline: none;
		box-shadow: inset 0 3px 0 var(--color-select);
	}

	header {
		display: flex;
		align-items: center;
		gap: 1rem;
		padding: 0 0.75rem;
		border-bottom: 1px solid var(--color-hairline);
		background: var(--color-surface-sunken);
		min-height: 2.4rem;
		flex-wrap: wrap;
	}

	h2 {
		font-size: 0.8rem;
		font-weight: 600;
		letter-spacing: 0.02em;
	}

	.tabs {
		display: flex;
		align-self: stretch;
	}

	.tabs button {
		font: inherit;
		background: none;
		border: none;
		border-bottom: 2px solid transparent;
		padding: 0 0.75rem;
		color: var(--color-ink-muted);
		cursor: pointer;
	}

	.tabs button:hover {
		color: var(--color-ink);
	}

	.tabs button.active {
		color: var(--color-ink);
		border-bottom-color: var(--color-select);
	}

	.switch {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		color: var(--color-ink-muted);
		cursor: pointer;
		user-select: none;
	}

	.switch input {
		accent-color: var(--color-select);
	}

	.actions {
		margin-left: auto;
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}

	.status {
		color: var(--color-ink-subtle);
		margin-right: 0.4rem;
	}

	.actions button,
	.export-actions button {
		font: inherit;
		padding: 0.25rem 0.6rem;
		border: 1px solid var(--color-hairline);
		background: var(--color-surface-raised);
		color: var(--color-ink-muted);
		cursor: pointer;
	}

	.actions button:hover:not(:disabled),
	.export-actions button:hover {
		color: var(--color-ink);
		border-color: var(--color-ink-subtle);
	}

	.actions button:disabled {
		opacity: 0.45;
		cursor: default;
	}

	.actions .primary,
	.export-actions .primary {
		border-color: var(--color-ink);
		background: var(--color-ink);
		color: var(--color-surface-raised);
	}

	.actions .primary:hover:not(:disabled),
	.export-actions .primary:hover {
		color: var(--color-surface-raised);
	}

	.actions .close {
		border: none;
		background: none;
		padding: 0.25rem;
		display: grid;
	}

	.close svg {
		width: 0.9rem;
		height: 0.9rem;
	}

	.body {
		flex: 1;
		overflow-y: auto;
		padding: 0.75rem 1rem 1rem;
	}

	.blurb {
		color: var(--color-ink-muted);
		margin-bottom: 0.75rem;
	}

	.hint {
		display: block;
		color: var(--color-ink-subtle);
		margin-top: 0.15rem;
	}

	.preview {
		margin-bottom: 0.75rem;
	}

	.controls {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
		gap: 0.9rem 1.5rem;
	}

	.control {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}

	.row label {
		flex: 1;
		font-weight: 500;
	}

	/* A changed value is marked the way an edited file is: a dot. */
	.control.changed .row label::after {
		content: '';
		display: inline-block;
		width: 0.4rem;
		height: 0.4rem;
		margin-left: 0.4rem;
		vertical-align: middle;
		border-radius: 50%;
		background: var(--color-select);
	}

	.value {
		display: inline-flex;
		align-items: baseline;
		gap: 0.15rem;
		font-variant-numeric: tabular-nums;
	}

	.value input {
		width: 4.2rem;
		font: inherit;
		text-align: right;
		padding: 0.1rem 0.3rem;
		border: 1px solid var(--color-hairline);
		background: var(--color-surface);
	}

	.unit {
		color: var(--color-ink-subtle);
		min-width: 0.9rem;
	}

	.reset {
		display: grid;
		padding: 0.15rem;
		border: none;
		background: none;
		color: var(--color-ink-subtle);
		cursor: pointer;
	}

	.reset:disabled {
		visibility: hidden;
	}

	.reset:hover {
		color: var(--color-ink);
	}

	.reset svg {
		width: 0.85rem;
		height: 0.85rem;
	}

	input[type='range'] {
		width: 100%;
		accent-color: var(--color-select);
	}

	select {
		font: inherit;
		padding: 0.2rem 0.3rem;
		border: 1px solid var(--color-hairline);
		background: var(--color-surface);
	}

	.help {
		color: var(--color-ink-subtle);
		line-height: 1.35;
	}

	.export {
		position: absolute;
		inset: 2.4rem 0 0;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 0.75rem 1rem;
		background: var(--color-surface-raised);
	}

	.export p {
		color: var(--color-ink-muted);
	}

	.export textarea {
		flex: 1;
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		font-size: 0.78rem;
		padding: 0.5rem;
		border: 1px solid var(--color-hairline);
		background: var(--color-surface);
		resize: none;
	}

	.export-actions {
		display: flex;
		gap: 0.4rem;
	}
</style>
