import { refreshPage } from '../refresh-page';
import { hold, sending } from './queue.svelte';

const INTERVAL_MS = 2000;

/**
 * Keeps a page up to date while photographs are on their way to it.
 *
 * An upload is finished before the photograph is: the renditions are made
 * afterwards, in the background. The queue refreshes the page once, at the end
 * of the transfer, which is nearly always too early. So photographs only turned
 * up when the artist thought to reload, and an empty collection went on saying
 * it was empty with sixty photographs in it.
 *
 * Asking again every couple of seconds rather than holding a connection open:
 * it is only ever the artist, only while there is something to wait for, and a
 * stream is one more thing a proxy in front of the gallery could buffer.
 *
 * Not while files are still going up. If a refresh does go wrong the page is
 * loaded again, and every transfer would have to start over. Nor once the
 * session has run out, when the page that came back would be a visitor's.
 *
 * Call during component setup.
 */
export function refreshWhile(processing: () => boolean) {
	const waiting = $derived(processing() && !sending() && !hold.stopped?.signedOut);

	$effect(() => {
		if (!waiting) return;

		const timer = setInterval(() => {
			if (document.visibilityState === 'visible') void refreshPage();
		}, INTERVAL_MS);
		return () => clearInterval(timer);
	});
}
