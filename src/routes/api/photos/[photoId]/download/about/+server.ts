import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { aboutFile, handOut, photoToDownload, remade, sizeOf } from '$lib/server/downloads';
import { hasOriginal } from '$lib/server/originals';

/** What a download will be called, and how large it is, before it is asked for. */
export const GET: RequestHandler = async (event) => {
	const { photo, terms } = photoToDownload(event.params.photoId, event);
	const file = await handOut(photo, terms);
	if (!file) error(404);

	let bytes = await sizeOf(photo, file, terms);
	// Not found out yet. It is about to be, and downloading it costs the same.
	if (bytes === null && file.remake && (await hasOriginal(photo.storageKey))) {
		bytes = (await remade(photo, terms.mark)).length;
	}
	return aboutFile(file.name, bytes);
};
