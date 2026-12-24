import { enqueue } from './queue.svelte';
import { imageType, type Dropped } from './files';

/**
 * Where a dropped file goes.
 *
 * The window-wide drop handler doesn't know what page it's on, and shouldn't:
 * pages claim the drop for as long as they're mounted, and the overlay reads
 * whatever is claimed. Nothing claimed means dropping is inert, which is the
 * right default — a visitor's stray drag, or an owner on a page with no sensible
 * destination, shouldn't raise a veil that leads nowhere.
 */

export type DropTarget =
	/** A collection page: files go straight in. */
	| { kind: 'collection'; slug: string; title: string }
	/**
	 * The artist page: there is no collection yet, so files are held and the
	 * create modal opens. The redirect to the new collection flushes them.
	 *
	 * The callback rides on the target because the overlay is mounted in the root
	 * layout, not by the page — there is no prop path from one to the other, and
	 * the page is the only thing that knows how to open its own modal.
	 */
	| { kind: 'create'; onHeld: (count: number) => void };

const store = $state<{ current: DropTarget | null; held: File[]; folder: string | null }>({
	current: null,
	held: [],
	folder: null
});

export function dropTarget(): DropTarget | null {
	return store.current;
}

/**
 * Claims the drop for a page. Pass `null` on unmount.
 *
 * Claiming a real collection also flushes anything held from an earlier drop, so
 * the drop-then-create round trip finishes itself: files land on the artist
 * page, the collection is created, its page mounts, and they start uploading
 * without the artist choosing them a second time.
 */
export function setDropTarget(target: DropTarget | null) {
	store.current = target;
	if (target?.kind === 'collection' && store.held.length > 0) {
		enqueue(store.held.splice(0, store.held.length), target.slug);
	}
}

/** Files dropped before a collection existed to put them in. */
export function hold({ files, folder }: Dropped): number {
	const incoming = files.filter((f) => imageType(f));
	store.held.push(...incoming);
	store.folder = folder;
	return incoming.length;
}

/**
 * The folder the held files came in, if they came in one. Almost always what the
 * artist would have typed as the title anyway.
 */
export function heldFolderName(): string | null {
	return store.folder;
}

/**
 * Forgets the held files.
 *
 * For when the collection meant for them could not be made. Left in place, they
 * would go into whichever collection was opened next.
 */
export function discardHeld() {
	store.held.splice(0, store.held.length);
	store.folder = null;
}
