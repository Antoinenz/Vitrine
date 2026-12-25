<script lang="ts">
	import type { Snippet } from 'svelte';
	import { humanSize } from '$lib/human-size';

	/**
	 * Says what a download button gives, while the pointer or the keyboard is on it:
	 * `IMG_3948.JPEG (4.3 MB)`.
	 *
	 * Asked of the server only then. The page does not say what files are called,
	 * and somebody passing through a collection has no use for it.
	 */
	let {
		href,
		align = 'center',
		children
	}: {
		/** Where the download itself is. */
		href: string;
		/** Which edge it lines up with, for a button near the side of the window. */
		align?: 'center' | 'end';
		/** The button, which gets the id of what describes it. */
		children: Snippet<[string | undefined]>;
	} = $props();

	const id = $props.id();

	let over = $state(false);
	let file = $state<{ name: string; bytes: number | null } | null>(null);

	$effect(() => {
		const about = `${href}/about`;
		file = null;
		if (!over) return;

		const abort = new AbortController();
		fetch(about, { signal: abort.signal })
			.then(async (response) => {
				if (response.ok) file = await response.json();
			})
			// It says nothing then. The button still works.
			.catch(() => undefined);
		return () => abort.abort();
	});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<span
	class="file"
	onpointerenter={(event) => {
		// A finger has no way of only pointing.
		if (event.pointerType !== 'touch') over = true;
	}}
	onpointerleave={() => (over = false)}
	onfocusin={(event) => {
		if ((event.target as Element).matches(':focus-visible')) over = true;
	}}
	onfocusout={() => (over = false)}
>
	{@render children(file ? id : undefined)}
	{#if file}
		<span class="tip" class:end={align === 'end'} role="tooltip" {id}>
			{file.name}{#if file.bytes !== null}&nbsp;({humanSize(file.bytes).replace(' ', ' ')}){/if}
		</span>
	{/if}
</span>

<style>
	.file {
		position: relative;
		display: inline-block;
	}

	.tip {
		position: absolute;
		z-index: 10;
		top: calc(100% + 0.5rem);
		left: 50%;
		translate: -50% 0;
		width: max-content;
		max-width: min(24rem, 80vw);
		padding: 0.3rem 0.55rem;
		border-radius: 4px;
		font-size: 0.75rem;
		line-height: 1.4;
		overflow-wrap: anywhere;
		font-variant-numeric: tabular-nums;
		color: #f5f3f0;
		background: #1c1917;
		box-shadow:
			0 0 0 1px rgb(255 255 255 / 0.14),
			0 4px 14px rgb(0 0 0 / 0.25);
		/* Never in the way of what is under it. */
		pointer-events: none;
		animation: appear 120ms ease-out;
	}

	.tip.end {
		left: auto;
		right: 0;
		translate: none;
	}

	@keyframes appear {
		from {
			opacity: 0;
		}
	}
</style>
