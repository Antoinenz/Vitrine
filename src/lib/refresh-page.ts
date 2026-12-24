import { refreshAll } from '$app/navigation';
import { navigating } from '$app/state';

/**
 * Fetches the current page's data again without anyone noticing.
 *
 * Not `invalidateAll`, for what it does besides. It clears `page.state`, which
 * is where an open photograph lives, so the viewer shut in the artist's face
 * whenever an upload finished. And either of them started during a navigation
 * replaces it, so a link clicked at the wrong moment did nothing at all. The
 * page being left does not need new data, and the one being arrived at is
 * fetching its own.
 *
 * And it asks whether the server is there first. When SvelteKit cannot fetch a
 * page's data it loads the page again from scratch, which over a connection
 * that dropped for a second throws away a half-typed form and the list of
 * uploads that failed because of it.
 */
export async function refreshPage(): Promise<void> {
	try {
		const answer = await fetch('/robots.txt', { method: 'HEAD', cache: 'no-store' });
		if (!answer.ok) return;
	} catch {
		return;
	}
	if (navigating.to) return;
	await refreshAll();
}
