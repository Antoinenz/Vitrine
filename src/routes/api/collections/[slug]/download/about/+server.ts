import type { RequestHandler } from './$types';
import { aboutFile, collectionToDownload, handOut, sizeOf } from '$lib/server/downloads';
import { listReadyForCollection } from '$lib/server/photo-store';

/**
 * What the ZIP will be called, and how large it is.
 *
 * Nothing in it is compressed, so that is what is in it added up. Without a size
 * when one of them has not been found out yet: making a whole collection again
 * because somebody moved a pointer would be too much.
 */
export const GET: RequestHandler = async (event) => {
	const { collection, terms, base } = collectionToDownload(event.params.slug, event);

	let total: number | null = 0;
	for (const photo of listReadyForCollection(collection.id)) {
		const file = await handOut(photo, terms);
		if (!file) continue;
		const bytes: number | null =
			(await sizeOf(photo, file, terms)) ??
			// The artist's own is without the watermark, which makes next to no difference.
			(terms.mayEdit ? photo.downloadBytes : null);
		if (bytes === null) {
			total = null;
			break;
		}
		total += bytes;
	}
	return aboutFile(`${base}.zip`, total);
};
