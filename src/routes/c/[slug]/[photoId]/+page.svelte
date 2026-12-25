<script lang="ts">
	import { goto, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import PhotoDialog from '$lib/components/PhotoDialog.svelte';
	import Viewer from '$lib/components/Viewer.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	/**
	 * The viewer opened directly — a shared link, a reload, or a crawler.
	 *
	 * Stepping between photos here uses `replaceState` rather than a navigation:
	 * arrowing through forty photographs shouldn't bury the collection page
	 * under forty history entries, and the URL still updates so any photo can be
	 * copied from the address bar.
	 */
	// Writable `$derived`: steps locally as you arrow through, but re-seeds from
	// the server whenever a fresh load arrives (someone pasted a different photo
	// URL, or hit back into this route).
	let index = $derived(data.index);
	const photo = $derived(data.photos[index]);
	let captioning = $state(false);

	function onIndexChange(next: number) {
		index = next;
		replaceState(
			resolve('/c/[slug]/[photoId]', {
				slug: data.collection.slug,
				photoId: data.photos[next].id
			}),
			{}
		);
	}

	function onClose() {
		void goto(resolve('/c/[slug]', { slug: data.collection.slug }));
	}
</script>

<svelte:head>
	<title>{data.collection.title} · {data.artist.name}</title>
	<meta property="og:title" content={data.collection.title} />
	{#if photo.caption}
		<meta name="description" content={photo.caption.slice(0, 160)} />
		<meta property="og:description" content={photo.caption.slice(0, 160)} />
	{/if}
	{#if data.collection.visibility !== 'public'}
		<meta name="robots" content="noindex" />
	{/if}
	<meta property="og:image" content="{page.url.origin}{photo.socialSrc}" />
	{#if photo.video && data.collection.visibility === 'public'}
		<meta property="og:video" content="{page.url.origin}{photo.video.src}" />
		<meta property="og:video:type" content="video/mp4" />
	{/if}
	<meta property="og:url" content={page.url.href} />
	<meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<Viewer
	photos={data.photos}
	{index}
	collectionTitle={data.collection.title}
	downloadsEnabled={data.collection.downloadsEnabled}
	onCaption={data.own ? () => (captioning = true) : undefined}
	{onIndexChange}
	{onClose}
/>

{#if data.own}
	<PhotoDialog
		slug={data.collection.slug}
		photo={captioning ? photo : undefined}
		own={data.own[photo.id]}
		onClose={() => (captioning = false)}
	/>
{/if}
