<script lang="ts">
	import { resolve } from '$app/paths';
	import { pushState, replaceState, preloadData, goto, beforeNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import PhotoImage from '$lib/components/PhotoImage.svelte';
	import Viewer from '$lib/components/Viewer.svelte';
	import { playIntoGrid, revealGrid, captureGrid } from '$lib/motion/stack-transition';
	import { eagerOnArrival, markArrived } from '$lib/motion/arrival';
	import { GRID_SIZES } from '$lib/photo-sizes';
	import { onMount, tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { countOf, lasting } from '$lib/video';
	import { entrance } from '$lib/motion/entrance';
	import EmptyState from '$lib/components/EmptyState.svelte';
	import Uploader from '$lib/components/Uploader.svelte';
	import CollectionSettings from '$lib/components/CollectionSettings.svelte';
	import ContextMenu from '$lib/components/ContextMenu.svelte';
	import FailedPhotos from '$lib/components/FailedPhotos.svelte';
	import FileTip from '$lib/components/FileTip.svelte';
	import PhotoDialog from '$lib/components/PhotoDialog.svelte';
	import { setDropTarget } from '$lib/upload/target.svelte';
	import { refreshWhile } from '$lib/upload/refresh.svelte';
	import { prefersReducedMotion } from '$lib/motion/gsap';
	import { capturePhotoOrigin, cancelPhotoOrigin } from '$lib/motion/photo-open';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const videos = $derived(data.photos.filter((p) => p.video).length);
	const processing = $derived(data.owner?.pending ?? 0);
	const failed = $derived(data.owner?.failed ?? []);
	const marking = $derived(data.owner?.marking ?? 0);
	const copying = $derived(data.owner?.copying ?? 0);
	refreshWhile(() => processing > 0 || marking > 0 || copying > 0);

	/**
	 * Opening a photo pushes its real URL while keeping the grid mounted behind
	 * the overlay, so closing is instant and the browser's back button does the
	 * natural thing. The same URL server-renders as a standalone page when
	 * opened cold — see `[photoId]/+page.server.ts`.
	 *
	 * Found by id, not by the position it had when it was opened. History keeps
	 * that position for as long as the tab lives, and the collection moves on: a
	 * photograph discarded or finished processing since then would put a different
	 * one on screen, and going forward to one past the end broke the page.
	 */
	const openIndex = $derived.by(() => {
		const id = page.state.photo?.id;
		if (!id) return null;
		const at = data.photos.findIndex((p) => p.id === id);
		return at === -1 ? null : at;
	});

	async function openPhoto(event: MouseEvent, index: number) {
		// Modified clicks and middle-clicks must keep opening a real tab.
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
		event.preventDefault();

		/**
		 * Where this photograph sits right now, so the viewer can fly it in from
		 * here rather than cutting to it. Captured before the await: `preloadData`
		 * can take long enough for a scroll to move the grid underneath.
		 */
		const frame = (event.currentTarget as HTMLElement).querySelector<HTMLElement>('.frame');
		if (frame) capturePhotoOrigin(frame);

		const href = resolve('/c/[slug]/[photoId]', {
			slug: data.collection.slug,
			photoId: shown[index].id
		});

		// Warm the route's data so a later hard refresh or share is instant. If it
		// fails, fall back to a full navigation rather than showing nothing.
		const result = await preloadData(href);
		if (result.type === 'loaded' && result.status === 200) {
			pushState(href, { photo: { id: shown[index].id, index } });
		} else {
			// A full navigation rebuilds the page, so the captured rectangle belongs
			// to a grid that no longer exists.
			cancelPhotoOrigin();
			await goto(href);
		}
	}

	function stepPhoto(next: number) {
		// Replaces rather than pushes: stepping through a collection shouldn't
		// require forty back presses to escape.
		replaceState(
			resolve('/c/[slug]/[photoId]', {
				slug: data.collection.slug,
				photoId: data.photos[next].id
			}),
			{
				photo: { id: data.photos[next].id, index: next }
			}
		);
	}

	function closePhoto() {
		// `history.back()` rather than a goto, so the entry pushed on open is
		// consumed instead of leaving a dangling forward step.
		history.back();
	}

	/**
	 * Brings the photo that was being viewed into view on the grid when the
	 * overlay closes. Without this, closing after arrowing deep into a
	 * collection dumps you back at the top with no idea where you were.
	 */
	let lastOpenIndex = $state<number | null>(null);
	$effect(() => {
		if (openIndex !== null) {
			lastOpenIndex = openIndex;
			return;
		}

		const index = lastOpenIndex;
		if (index === null) return;
		lastOpenIndex = null;

		/**
		 * Deferred by two frames rather than scrolling immediately.
		 *
		 * Closing goes through `history.back()`, and SvelteKit restores the scroll
		 * position it recorded for that history entry — which is wherever the grid
		 * was when the photo was opened. Scrolling synchronously here happens
		 * *before* that restoration and is silently overwritten, so the page ends
		 * up back at the top. Waiting until after layout has settled lets our
		 * scroll win.
		 */
		requestAnimationFrame(() => {
			requestAnimationFrame(() => {
				gridEl?.querySelectorAll('[data-photo]')[index]?.scrollIntoView({
					block: 'center',
					/*
					 * Glides rather than jumping. Closing the viewer already replaces
					 * the whole screen; teleporting the page underneath at the same
					 * moment leaves no clue that the grid moved at all, so a visitor
					 * deep in a long collection cannot tell where they have landed.
					 * Watching it travel is what makes the position legible.
					 */
					behavior: prefersReducedMotion() ? 'auto' : 'smooth'
				});
			});
		});
	});

	const c = $derived(data.collection);
	const title = $derived(data.artist.name ? `${c.title} · ${data.artist.name}` : c.title);

	/**
	 * Captures the grid on the way out, so the photographs collapse back into
	 * their stack instead of simply disappearing.
	 *
	 * `beforeNavigate` rather than a click handler on the back link, so the
	 * browser's own Back button and a swipe-back gesture animate too — those are
	 * how most people actually leave a page.
	 */
	beforeNavigate((nav) => {
		if (nav.to?.route.id !== '/') return;
		if (gridEl) captureGrid(gridEl, c.id);
	});

	let gridEl = $state<HTMLElement>();

	// ------------------------------------------------------------- selecting

	/**
	 * Which photographs are selected, in no particular order.
	 *
	 * An array rather than a `Set`, because it is small, it is read in the
	 * template on every render, and `includes` on a handful of ids is not worth a
	 * reactive collection wrapper to avoid.
	 */
	let selected = $state<string[]>([]);

	/**
	 * The last photograph checked, so Shift can extend from it.
	 *
	 * Held as an index rather than an id: a range is a run of positions in the
	 * grid, and the artist is reasoning about what they can see.
	 */
	let anchor = -1;

	const selectedCount = $derived(selected.length);
	const isSelected = (id: string) => selected.includes(id);

	function toggle(index: number, id: string, shiftKey: boolean) {
		if (shiftKey && anchor >= 0) {
			const [from, to] = anchor < index ? [anchor, index] : [index, anchor];
			const range = shown.slice(from, to + 1).map((p) => p.id);

			// Adds to the selection rather than replacing it, so several runs can be
			// gathered up — and never removes, because a Shift-click that quietly
			// deselected half of what was chosen would be a nasty surprise.
			selected = [...new Set([...selected, ...range])];
			return;
		}

		anchor = index;
		selected = isSelected(id) ? selected.filter((s) => s !== id) : [...selected, id];
	}

	function clearSelection() {
		selected = [];
		anchor = -1;
	}

	function selectAll() {
		selected = data.photos.map((p) => p.id);
	}

	/**
	 * Dropped whenever the collection changes underneath.
	 *
	 * An upload calls `invalidateAll`, and a selection of ids that are no longer
	 * on the page would leave the ribbon claiming a count it cannot act on.
	 */
	$effect(() => {
		const ids = new Set(data.photos.map((p) => p.id));
		const surviving = selected.filter((id) => ids.has(id));
		if (surviving.length !== selected.length) selected = surviving;
	});

	// ------------------------------------------------------------- settings

	/**
	 * Opened by the address when it says so, which is how the gallery's menu and
	 * the old workbench address get here.
	 *
	 * After mounting rather than from the start, so that the form is never part of
	 * the server's page. Svelte forgets what an input holds once it has hydrated
	 * it, and the next change to anything around it put the saved values back over
	 * whatever had been typed.
	 */
	let editingSettings = $state(false);
	onMount(() => {
		editingSettings = data.mayEdit && page.url.searchParams.has('settings');
	});

	function closeSettings() {
		editingSettings = false;
		// Or a reload, or the link copied from the address bar, would open it again.
		if (location.search) {
			replaceState(resolve('/c/[slug]', { slug: data.collection.slug }), page.state);
		}
	}

	let showingFailed = $state(false);

	// ------------------------------------------------------------- one photograph

	type PhotoView = (typeof data.photos)[number];

	let menuFor = $state<PhotoView | null>(null);
	let menuAt = $state({ x: 0, y: 0 });

	/** Ours, unless the browser's was asked for. See the artist page. */
	function onPhotoContextMenu(event: MouseEvent, photo: PhotoView) {
		if (!data.mayEdit || reordering || event.shiftKey) return;
		event.preventDefault();
		menuFor = photo;
		menuAt = { x: event.clientX, y: event.clientY };
	}

	let captioningId = $state<string | null>(null);

	/**
	 * Does something to the menu's photograph, having closed the menu.
	 *
	 * Handed the id rather than reading it, for the reason on the artist page: what
	 * the menu is about is gone once it has closed.
	 */
	function fromMenu(id: string, action: (id: string) => void) {
		menuFor = null;
		action(id);
	}

	const trashPhoto = (id: string) => submitPhotoAction('?/trashPhotos', { ids: id });

	// ------------------------------------------------------------- reordering

	/**
	 * A mode, as on the artist page and for the same reason: these are links first,
	 * and a photograph that slid away whenever a click landed slightly wrong would
	 * be worse than one more button.
	 */
	let reordering = $state(false);
	let localOrder = $state<string[] | null>(null);
	let orderBefore: string[] = [];
	let draggingId = $state<string | null>(null);
	let reorderForm = $state<HTMLFormElement>();
	let reorderFields = $state({ id: '', before: '', after: '' });

	/** The photographs, in the order they are being dragged into while they are. */
	const shown = $derived(
		localOrder
			? localOrder
					.map((id) => data.photos.find((p) => p.id === id))
					.filter((p): p is PhotoView => !!p)
			: data.photos
	);

	function startReordering() {
		clearSelection();
		reordering = true;
	}

	function stopReordering() {
		reordering = false;
		draggingId = null;
	}

	function onDragStart(event: DragEvent, id: string) {
		if (!reordering) return;
		draggingId = id;
		orderBefore = shown.map((p) => p.id);
		localOrder = orderBefore;
		// Required for a drag to start at all in Firefox.
		event.dataTransfer?.setData('text/plain', id);
		if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
	}

	function onDragOver(event: DragEvent, overId: string) {
		if (!draggingId || !localOrder) return;
		event.preventDefault();
		if (draggingId === overId) return;

		const next = localOrder.filter((id) => id !== draggingId);
		next.splice(localOrder.indexOf(overId), 0, draggingId);
		localOrder = next;
	}

	function onDragEnd() {
		const id = draggingId;
		draggingId = null;
		if (id) commitOrder(id);
	}

	/** One place along, for the keyboard and for fingers, neither of which can drag. */
	function moveBy(id: string, by: number) {
		orderBefore = shown.map((p) => p.id);
		const next = orderBefore.filter((other) => other !== id);
		next.splice(orderBefore.indexOf(id) + by, 0, id);
		localOrder = next;
		commitOrder(id);
	}

	/** Names the neighbours rather than a position. See the `reorder` action. */
	function commitOrder(id: string) {
		if (!localOrder) return;
		const at = localOrder.indexOf(id);
		if (at === orderBefore.indexOf(id)) {
			localOrder = null;
			return;
		}
		reorderFields = { id, before: localOrder[at - 1] ?? '', after: localOrder[at + 1] ?? '' };
		tick().then(() => reorderForm?.requestSubmit());
	}

	let photoActionForm = $state<HTMLFormElement>();
	let photoAction = $state({ action: '', ids: '', photoId: '' });

	function submitPhotoAction(action: string, fields: { ids?: string; photoId?: string } = {}) {
		photoAction = { action, ids: fields.ids ?? '', photoId: fields.photoId ?? '' };
		tick().then(() => photoActionForm?.requestSubmit());
	}

	function trashSelected() {
		submitPhotoAction('?/trashPhotos', { ids: selected.join(',') });
	}

	function setCover(photoId: string) {
		submitPhotoAction('?/setCover', { photoId });
	}

	/**
	 * Photographs dropped anywhere on this page go into this collection.
	 *
	 * The artist page takes a dropped *folder* and makes a collection from it;
	 * here there is already a collection, so files land straight in it. That
	 * difference is the whole reason the target is set per page rather than once
	 * globally — the same gesture should mean the obvious thing in each place.
	 *
	 * Owner only, so a visitor never has the overlay mounted at all.
	 */
	$effect(() => {
		if (!data.mayEdit) return;
		setDropTarget({ kind: 'collection', slug: c.slug, title: c.title });
		return () => setDropTarget(null);
	});

	/**
	 * Plays the arriving transition, or falls back to a plain reveal.
	 *
	 * `playIntoGrid` returns false whenever there is nothing to continue from — a
	 * shared link opened cold, a reload, a back navigation, or reduced motion —
	 * so the same code path covers every way of reaching this page. The
	 * destination looks identical either way; only the journey differs.
	 */
	/**
	 * Which collection has already been revealed, so it happens once per arrival.
	 *
	 * A plain `let`, not `$state`: it is read and written inside the effect below,
	 * and reactive state would make that a loop.
	 *
	 * The guard exists because the reveal is an *arrival* animation, and the
	 * effect re-runs on every data change, not just on arrival. When an upload
	 * finishes, the queue calls `invalidateAll()`; the load re-runs, `c` is a new
	 * object, and the effect fires again — with nothing pending to continue from,
	 * so `playIntoGrid` returns false and the entire grid fades and rises from
	 * scratch. Every photograph on the page would flash after each batch of
	 * uploads. Photos are visible by default, so newly-arrived ones simply appear
	 * rather than animating, which is the right behaviour anyway: they were added,
	 * not navigated to.
	 */
	/**
	 * Built once, deliberately.
	 *
	 * Svelte destroys and recreates an attachment whenever its expression
	 * changes, and `entrance({ … })` returns a fresh closure on every render — so
	 * inlining it in the markup would replay the header animation on every state
	 * change, including the `invalidateAll()` that fires when an upload finishes.
	 * A stable reference runs it once, on mount.
	 */
	const headEntrance = entrance({ stagger: '.head > *' });

	/**
	 * Whether the page has scrolled past its own header.
	 *
	 * Drives the slim bar that takes the header's place, so the collection's name
	 * and the way back are still there deep into a long scroll — which is exactly
	 * where a visitor is most likely to have forgotten both.
	 */
	let pastHeader = $state(false);

	/**
	 * An IntersectionObserver on the header rather than a scroll listener.
	 *
	 * A scroll handler runs on every frame of every scroll and would have to read
	 * `getBoundingClientRect`, forcing layout each time. This fires twice: once
	 * when the header leaves, once when it comes back.
	 */
	function headerWatch(node: HTMLElement) {
		const observer = new IntersectionObserver(
			([entry]) => {
				pastHeader = !entry.isIntersecting;
			},
			// Swaps over as the header's last line clears the top of the window.
			{ threshold: 0, rootMargin: '0px' }
		);
		observer.observe(node);
		return () => observer.disconnect();
	}

	let revealedFor: string | null = null;

	/**
	 * The collection whose grid has finished arriving, which releases the
	 * photographs held back during the flight. See `arrival.ts`.
	 *
	 * `$state` read through a `$derived` rather than assigned in the effect below,
	 * because the answer is needed *during* the first render — an image held back
	 * a frame too late has already been requested.
	 */
	let landed = $state<string | null>(null);

	/**
	 * Which photographs may load right now. `null` means all of them, which is
	 * every case except the first flight into a collection.
	 */
	const eager = $derived(landed === c.id ? null : eagerOnArrival(c.id));

	$effect(() => {
		const el = gridEl;
		if (!el) return;

		const id = c.id;
		if (revealedFor === id) return;
		revealedFor = id;

		let cancelled = false;
		void playIntoGrid(el, id).then((played) => {
			// Released whether or not anything played: nothing else will, and a grid
			// that never loads its photographs is far worse than one that stutters.
			markArrived(id);
			landed = id;
			if (!played && !cancelled) revealGrid(el);
		});

		return () => {
			cancelled = true;
		};
	});
</script>

<svelte:head>
	<title>{title}</title>
	{#if c.description}
		<meta name="description" content={c.description.slice(0, 160)} />
	{/if}
	<meta property="og:title" content={c.title} />
	<meta property="og:type" content="article" />
	<meta property="og:url" content={page.url.href} />
	{#if data.photos.length > 0}
		<!-- Absolute, and in a format every scraper decodes: relative URLs are
		     rejected outright, and several crawlers still can't read AVIF or WebP.
		     `page.url.origin` reflects ORIGIN in production. -->
		<meta property="og:image" content="{page.url.origin}{data.photos[0].socialSrc}" />
		<meta name="twitter:card" content="summary_large_image" />
	{/if}
	<!-- Unlisted collections are reachable by link but shouldn't be indexed;
	     that's the difference the artist chose when picking the state. -->
	{#if c.visibility !== 'public'}
		<meta name="robots" content="noindex" />
	{/if}
</svelte:head>

<a class="back" href={resolve('/')}>← {data.artist.name || 'Back'}</a>

<!--
	Unlike the artist page's header, this one animates however the visitor
	arrived. There the header was already on screen before they left, so
	re-introducing it on the way back would be a lie; here the title is new
	content every time.

	It runs during the stack→grid flight rather than waiting for it. The two
	don't compete: the photographs are moving through the grid below while this
	settles above them, and holding the title back until the flight finished
	would leave the page headless for the most conspicuous half-second it has.
-->
<!--
	The header's stand-in once it has scrolled away.

	`position: fixed`, deliberately, not `sticky`: a sticky element participates
	in layout and would sit inside the flow the stack→grid transition measures.
	Fixed takes it out entirely, so the rectangles the animation was captured
	against are unchanged.

	`aria-hidden` while it is off screen, so a screen reader doesn't meet the
	collection's name and a second back link that a sighted visitor cannot see.
-->
<div class="topbar" class:shown={pastHeader} aria-hidden={!pastHeader}>
	<a class="topbar-back" href={resolve('/')} tabindex={pastHeader ? 0 : -1}>
		<span aria-hidden="true">←</span> Back
	</a>
	<span class="topbar-title">{c.title}</span>
</div>

<header class="head" {@attach headEntrance} {@attach headerWatch}>
	<h1>{c.title}</h1>
	{#if c.description}
		<p class="description">{c.description}</p>
	{/if}
	<p class="count">
		{countOf(data.photos.length - videos, videos)}
		{#if c.zipEnabled && data.photos.length > 0}
			<span class="sep">·</span>
			{@const zip = resolve('/api/collections/[slug]/download', { slug: c.slug })}
			<FileTip href={zip}>
				{#snippet children(tip)}
					<a class="zip" href={zip} aria-describedby={tip}>Download all</a>
				{/snippet}
			</FileTip>
		{/if}
		{#if processing > 0}
			<span class="sep">·</span>
			<span role="status">{processing} processing…</span>
		{/if}
		{#if marking > 0}
			<span class="sep">·</span>
			<span role="status">
				{data.owner?.watermark ? 'watermarking' : 'removing the watermark from'}
				{marking}…
			</span>
		{/if}
		{#if copying > 0 && marking === 0}
			<span class="sep">·</span>
			<span role="status">
				making {copying} full-size {copying === 1 ? 'video' : 'videos'} to download…
			</span>
		{/if}
		{#if failed.length > 0}
			<span class="sep">·</span>
			<button type="button" class="failed" onclick={() => (showingFailed = true)}>
				{failed.length} couldn’t be processed
			</button>
		{/if}
	</p>
	{#if data.mayEdit}
		<div class="owner-tools">
			{#if data.photos.length > 0 || processing > 0}
				<Uploader slug={c.slug} videos={data.owner?.takesVideos} />
			{/if}
			{#if data.photos.length > 1 && !reordering}
				<button type="button" onclick={startReordering}>Reorder</button>
			{/if}
			<button type="button" onclick={() => (editingSettings = true)}>Settings</button>
		</div>
	{/if}
	{#if form?.scope === 'photos' && form.message}
		<p class="problem" role="alert">{form.message}</p>
	{/if}
</header>

{#if data.owner}
	<CollectionSettings
		open={editingSettings}
		collection={c}
		owner={data.owner}
		contents={countOf(data.photos.length - videos + failed.length + processing, videos)}
		onClose={closeSettings}
	/>
	<PhotoDialog
		slug={c.slug}
		photo={data.photos.find((p) => p.id === captioningId)}
		own={captioningId ? data.owner.photos[captioningId] : undefined}
		onClose={() => (captioningId = null)}
	/>
	<FailedPhotos open={showingFailed} {failed} onClose={() => (showingFailed = false)} />

	<ContextMenu
		open={menuFor !== null}
		x={menuAt.x}
		y={menuAt.y}
		label="Actions for this photograph"
		onClose={() => (menuFor = null)}
	>
		{#if menuFor}
			{@const { id } = menuFor}
			<a
				href={resolve('/c/[slug]/[photoId]', { slug: c.slug, photoId: id })}
				target="_blank"
				rel="noopener"
				onclick={() => (menuFor = null)}
			>
				Open in new tab
			</a>
			<hr />
			<button type="button" onclick={() => fromMenu(id, (id) => (captioningId = id))}
				>Caption…</button
			>
			<button
				type="button"
				disabled={data.owner.coverPhotoId === id}
				onclick={() => fromMenu(id, setCover)}
			>
				{data.owner.coverPhotoId === id ? 'Already the cover' : 'Set as cover'}
			</button>
			{#if data.photos.length > 1}
				<button type="button" onclick={() => fromMenu(id, startReordering)}
					>Reorder photographs</button
				>
			{/if}
			<hr />
			<button type="button" class="danger" onclick={() => fromMenu(id, trashPhoto)}>
				Move to trash
			</button>
		{/if}
	</ContextMenu>
{/if}

{#if data.photos.length === 0}
	{#if data.mayEdit}
		<EmptyState
			title={processing > 0 ? 'Getting everything ready' : 'This collection is empty'}
			message={processing > 0
				? 'They’ll appear here as each one is finished.'
				: 'Drop photographs anywhere on this page, or choose them below.'}
		>
			<Uploader slug={c.slug} videos={data.owner?.takesVideos} />
		</EmptyState>
	{:else}
		<!--
			A visitor is told what they found, not what the artist has yet to do.
			"Still being prepared" was a promise the gallery cannot keep on the
			artist's behalf.
		-->
		<EmptyState
			title="Nothing here yet"
			message="This collection doesn't have any photographs in it."
		/>
	{/if}
{:else}
	<!--
		`data-photo` on each figure marks the elements the stack→grid transition
		animates into. The first few match the photos shown in the stack on the
		artist page, in the same order, so they can be paired up by index.
	-->
	{#if data.mayEdit}
		<form
			method="POST"
			action={photoAction.action}
			bind:this={photoActionForm}
			use:enhance={() =>
				async ({ update }) => {
					await update({ reset: false });
					clearSelection();
				}}
			hidden
		>
			<input type="hidden" name="ids" value={photoAction.ids} />
			<input type="hidden" name="photoId" value={photoAction.photoId} />
		</form>

		<form
			method="POST"
			action="?/reorder"
			bind:this={reorderForm}
			use:enhance={() =>
				async ({ update }) => {
					await update({ reset: false });
					// Back to the server's answer, unless another drag began meanwhile.
					if (!draggingId) localOrder = null;
				}}
			hidden
		>
			<input type="hidden" name="id" value={reorderFields.id} />
			<input type="hidden" name="before" value={reorderFields.before} />
			<input type="hidden" name="after" value={reorderFields.after} />
		</form>

		{#if reordering}
			<div class="ribbon" role="status">
				<span>Drag the photographs into the order you want, or use the arrows.</span>
				<button type="button" onclick={stopReordering}>Done</button>
			</div>
		{/if}

		<!--
			Appears only once something is chosen.
			
			A bar of disabled buttons above every collection would be permanent
			furniture for an occasional job, on a page whose purpose is looking at
			photographs.
		-->
		{#if selectedCount > 0}
			<div class="ribbon" role="toolbar" aria-label="Selected photographs">
				<span class="count">
					{selectedCount}
					{selectedCount === 1 ? 'photograph' : 'photographs'} selected
				</span>

				<div class="ribbon-actions">
					{#if selectedCount < data.photos.length}
						<button type="button" onclick={selectAll}>Select all</button>
					{/if}
					<button type="button" onclick={clearSelection}>Deselect</button>
					<!-- Words belong to one photograph and a collection has one cover, so
					     these two need exactly one rather than at least one. -->
					<button
						type="button"
						disabled={selectedCount !== 1}
						onclick={() => (captioningId = selected[0])}
					>
						Caption
					</button>
					<button
						type="button"
						disabled={selectedCount !== 1}
						onclick={() => setCover(selected[0])}
					>
						Set as cover
					</button>
					<button type="button" class="danger" onclick={trashSelected}>Move to trash</button>
				</div>
			</div>
		{/if}
	{/if}

	<div class="grid" class:reordering bind:this={gridEl}>
		{#each shown as photo, i (photo.id)}
			<figure
				data-photo={photo.id}
				data-index={i}
				class:selected={isSelected(photo.id)}
				class:dragging={draggingId === photo.id}
				draggable={reordering ? true : undefined}
				oncontextmenu={(e) => onPhotoContextMenu(e, photo)}
				ondragstart={(e) => onDragStart(e, photo.id)}
				ondragover={(e) => onDragOver(e, photo.id)}
				ondragend={onDragEnd}
				ondrop={(e) => reordering && e.preventDefault()}
			>
				{#if reordering}
					{@const name = data.owner?.photos[photo.id]?.name ?? 'photograph'}
					<div class="movers">
						<button
							type="button"
							disabled={i === 0}
							aria-label="Move {name} earlier"
							onclick={() => moveBy(photo.id, -1)}>←</button
						>
						<button
							type="button"
							disabled={i === shown.length - 1}
							aria-label="Move {name} later"
							onclick={() => moveBy(photo.id, 1)}>→</button
						>
					</div>
				{:else if data.mayEdit}
					<!--
						A checkbox, not a click on the photograph.

						Clicking a photograph opens it, and that has to keep being true —
						taking over the primary action of a gallery so that management can
						borrow it is how a viewer becomes a file manager by accident.
						Shift extends from the last one checked.
					-->
					<button
						type="button"
						class="tick"
						role="checkbox"
						aria-checked={isSelected(photo.id)}
						aria-label="Select {photo.alt || 'photograph'}"
						onclick={(e) => toggle(i, photo.id, e.shiftKey)}
					>
						<svg viewBox="0 0 16 16" aria-hidden="true">
							<path
								d="M3.5 8.5l3 3 6-6.5"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
							/>
						</svg>
					</button>
				{/if}
				<!-- A real link, so it can be opened in a new tab, copied, and
				     followed without JavaScript. The click handler upgrades it to an
				     in-place overlay when it can. -->
				<a
					href={resolve('/c/[slug]/[photoId]', {
						slug: data.collection.slug,
						photoId: photo.id
					})}
					onclick={(e) => openPhoto(e, i)}
				>
					<PhotoImage
						{photo}
						sizes={GRID_SIZES}
						loading={i < 6 ? 'eager' : 'lazy'}
						fetchpriority={i < 3 ? 'high' : 'auto'}
						hold={eager !== null && !eager.has(photo.id)}
					/>
					{#if photo.video}
						<span class="film">
							<span aria-hidden="true">▶</span>
							<span class="sr-only">Video,</span>
							{lasting(photo.video.duration)}
						</span>
					{/if}
				</a>
				{#if photo.caption}
					<figcaption>{photo.caption.split('\n', 1)[0]}</figcaption>
				{/if}
			</figure>
		{/each}
	</div>
{/if}

{#if openIndex !== null}
	<Viewer
		photos={data.photos}
		index={openIndex}
		collectionTitle={c.title}
		downloadsEnabled={c.downloadsEnabled}
		onCaption={data.mayEdit ? (id) => (captioningId = id) : undefined}
		onIndexChange={stepPhoto}
		onClose={closePhoto}
	/>
{/if}

<style>
	figure a {
		position: relative;
		display: block;
		cursor: zoom-in;
	}

	figure a:has(.film) {
		cursor: pointer;
	}

	/* Bottom right, where every other place that shows videos puts it. */
	.film {
		position: absolute;
		right: 0.5rem;
		bottom: 0.5rem;
		padding: 0.15rem 0.4rem;
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: #fff;
		background: rgb(0 0 0 / 0.6);
		pointer-events: none;
	}

	figure {
		position: relative;
	}

	/*
	 * The blue box with a white tick, in the corner of the frame.
	 *
	 * Quiet until the photograph is approached, and permanent once it is chosen —
	 * a checked box that faded out when the cursor left would make a selection
	 * impossible to survey.
	 */
	.tick {
		position: absolute;
		top: 0.5rem;
		left: 0.5rem;
		z-index: 2;
		display: grid;
		place-items: center;
		width: 1.4rem;
		height: 1.4rem;
		padding: 0;
		border: 1px solid var(--color-hairline);
		background: var(--color-surface-raised);
		color: transparent;
		cursor: pointer;
		opacity: 0;
		transition:
			opacity var(--duration-hover) var(--ease-out-soft),
			background-color 120ms linear;
	}

	.tick svg {
		width: 0.9rem;
		height: 0.9rem;
	}

	figure:hover .tick,
	figure:focus-within .tick,
	.tick[aria-checked='true'] {
		opacity: 1;
	}

	.tick[aria-checked='true'] {
		background: var(--color-select);
		border-color: var(--color-select);
		color: #fff;
	}

	/* The photograph itself dims, so a selection reads from across the page
	   rather than only at the corners. */
	figure.selected :global(.frame) {
		outline: 2px solid var(--color-select);
		outline-offset: 2px;
	}

	.ribbon {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		max-width: 78rem;
		margin: 0 auto 1rem;
		padding: 0.6rem 1.5rem;
		border-top: 1px solid var(--color-hairline);
		border-bottom: 1px solid var(--color-hairline);
		font-size: 0.88rem;
		color: var(--color-ink-muted);
	}

	.ribbon-actions {
		display: flex;
		gap: 0.5rem;
	}

	/* Square corners, like every other control here. */
	.ribbon button {
		font: inherit;
		font-size: 0.82rem;
		padding: 0.3rem 0.7rem;
		border: 1px solid var(--color-hairline);
		background: none;
		color: var(--color-ink-muted);
		cursor: pointer;
	}

	.ribbon button:hover:not(:disabled) {
		background: var(--color-surface-sunken);
		color: var(--color-ink);
	}

	.ribbon button:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.ribbon .danger:hover:not(:disabled) {
		color: var(--color-danger, #b42318);
		border-color: currentColor;
		background: none;
	}

	/* Same measure and padding as the grid, so every element on the page shares
	   one left edge. */
	.back {
		display: block;
		max-width: 78rem;
		margin: 2rem auto 0;
		padding: 0 1.5rem;
		font-size: 0.85rem;
		color: var(--color-ink-subtle);
		text-decoration: none;
	}

	.back:hover {
		color: var(--color-ink);
	}

	.head {
		max-width: 78rem;
		margin: 3rem auto 4rem;
		padding: 0 1.5rem;
	}

	/* Prose keeps a readable line length inside the wider container. */
	.description {
		max-width: 38rem;
	}

	h1 {
		margin: 0;
		font-size: 1.75rem;
		font-weight: 600;
		letter-spacing: -0.02em;
	}

	.description {
		margin: 0.75rem 0 0;
		font-size: 1rem;
		line-height: 1.65;
		color: var(--color-ink-muted);
		text-wrap: pretty;
	}

	.topbar {
		position: fixed;
		inset: 0 0 auto;
		z-index: 40;
		display: grid;
		/* Three tracks with equal outer ones, so the title is centred against the
		   window rather than against whatever the back link happens to measure. */
		grid-template-columns: 1fr auto 1fr;
		align-items: center;
		gap: 1rem;
		padding: 0.7rem 1.5rem;
		background: var(--color-surface-raised);
		border-bottom: 1px solid var(--color-hairline);

		/* Out of the way, and untouchable, until it is wanted. */
		opacity: 0;
		transform: translateY(-100%);
		pointer-events: none;
		transition:
			opacity 220ms var(--ease-out-soft),
			transform 220ms var(--ease-out-soft);
	}

	.topbar.shown {
		opacity: 1;
		transform: none;
		pointer-events: auto;
	}

	.topbar-title {
		grid-column: 2;
		font-size: 0.9rem;
		font-weight: 600;
		letter-spacing: -0.01em;
		/* A long title truncates rather than pushing the bar taller mid-scroll. */
		max-width: 60vw;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.topbar-back {
		grid-column: 1;
		justify-self: start;
		font-size: 0.85rem;
		color: var(--color-ink-muted);
		text-decoration: none;
	}

	.topbar-back:hover {
		color: var(--color-ink);
	}

	@media (prefers-reduced-motion: reduce) {
		.topbar {
			transition: none;
		}
	}

	.owner-tools {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: 0.9rem;
	}

	/* The same as the row at the top of the artist page. */
	.owner-tools button {
		font: inherit;
		font-size: 0.82rem;
		padding: 0.4rem 0.8rem;
		border: 1px solid var(--color-hairline);
		background: none;
		color: var(--color-ink-muted);
		cursor: pointer;
	}

	.owner-tools button:hover {
		background: var(--color-surface-sunken);
		color: var(--color-ink);
	}

	.failed {
		font: inherit;
		padding: 0;
		border: 0;
		background: none;
		color: #b3261e;
		text-decoration: underline;
		cursor: pointer;
	}

	.problem {
		margin: 0.75rem 0 0;
		font-size: 0.85rem;
		color: #b3261e;
	}

	/*
	 * On the independent `rotate` property, like the artist page's, because GSAP
	 * owns `transform`. Half the angle: these are several times the size, and the
	 * corner of a large print travels much further than the corner of a small one.
	 */
	@keyframes jiggle {
		0%,
		100% {
			rotate: calc(var(--jiggle-angle, 0.7deg) * -0.5);
		}
		50% {
			rotate: calc(var(--jiggle-angle, 0.7deg) * 0.5);
		}
	}

	.reordering figure {
		animation: jiggle var(--jiggle-period, 0.28s) ease-in-out infinite;
		cursor: grab;
	}

	.reordering figure:nth-child(even) {
		animation-delay: calc(var(--jiggle-period, 0.28s) * -0.5);
	}

	.reordering figure.dragging {
		opacity: 0.4;
		animation: none;
	}

	/* Nothing here is a link while the photographs are being arranged. */
	.reordering figure a {
		pointer-events: none;
	}

	.movers {
		position: absolute;
		top: 0.5rem;
		left: 0.5rem;
		z-index: 2;
		display: flex;
		gap: 0.25rem;
	}

	.movers button {
		width: 2.2rem;
		height: 2.2rem;
		border: 1px solid var(--color-hairline);
		background: var(--color-surface-raised);
		color: var(--color-ink);
		cursor: pointer;
	}

	.movers button:disabled {
		opacity: 0.4;
		cursor: default;
	}

	@media (prefers-reduced-motion: reduce) {
		.reordering figure {
			animation: none;
			outline: 1px dashed var(--color-hairline);
			outline-offset: 4px;
		}
	}

	.count {
		margin: 0.75rem 0 0;
		font-size: 0.8rem;
		color: var(--color-ink-subtle);
	}

	.sep {
		margin: 0 0.15rem;
	}

	.zip {
		color: var(--color-accent);
		text-decoration: none;
		border-bottom: 1px solid color-mix(in oklab, var(--color-accent) 30%, transparent);
	}

	.zip:hover {
		border-bottom-color: currentColor;
	}

	/*
	 * A plain responsive grid rather than a masonry layout: every cell keeps the
	 * photo's own aspect ratio, and the row heights stay predictable. That
	 * predictability matters — the page transition measures these rectangles, and
	 * a masonry reflow between measuring and animating would land photos in the
	 * wrong place.
	 */
	.grid {
		max-width: 78rem;
		margin: 0 auto;
		padding: 0 1.5rem 8rem;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(22rem, 100%), 1fr));
		gap: 2.5rem 2rem;
		/*
		 * Photographs in a row sit centred against each other rather than hanging
		 * from the top. Every cell keeps its own aspect ratio, so a landscape frame
		 * beside a portrait one left a ragged top edge and a large void beneath the
		 * short one; centring shares that space and the row reads as one line of
		 * prints.
		 */
		align-items: center;
	}

	figure {
		margin: 0;
	}

	/* Its first line. All of it is under the photograph once it is open. */
	figcaption {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		overflow-wrap: anywhere;
		margin-top: 0.6rem;
		font-size: 0.8rem;
		line-height: 1.5;
		color: var(--color-ink-subtle);
		text-wrap: pretty;
	}
</style>
