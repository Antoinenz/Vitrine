import { error } from '@sveltejs/kit';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { stat } from 'node:fs/promises';
import type { RequestHandler } from './$types';
import { derivativePath } from '$lib/server/storage';
import { handOut, photoToDownload, remade } from '$lib/server/downloads';
import { hasOriginal, openOriginal } from '$lib/server/originals';
import { attachment } from '$lib/server/http';

async function openFilm(key: string) {
	const path = derivativePath(key);
	const info = await stat(path).catch(() => null);
	return info && { size: info.size, body: createReadStream(path) };
}

/** Downloads a single photograph: its original, or what stands in for it. */
export const GET: RequestHandler = async (event) => {
	const { photo, terms } = photoToDownload(event.params.photoId, event);
	const given = await handOut(photo, terms);
	if (!given) error(404);

	/**
	 * When the artist has asked for it, metadata is stripped on the way out.
	 * That means re-encoding, so the file is no longer bit-identical to what was
	 * uploaded — the honest cost of not handing out GPS coordinates. It also
	 * means buffering, so it is only done when actually requested.
	 *
	 * The same goes for a watermark, except that the artist gets their own work
	 * back without one.
	 */
	if (given.remake) {
		if (!(await hasOriginal(photo.storageKey))) error(404);
		const made = await remade(photo, terms.mark);
		return new Response(new Uint8Array(made), {
			headers: {
				'content-type': 'image/jpeg',
				'content-length': String(made.length),
				'content-disposition': attachment(given.name),
				'cache-control': 'private, no-store'
			}
		});
	}

	const file = given.film ? await openFilm(given.film) : await openOriginal(photo.storageKey);
	if (!file) error(404);

	// Streamed, so a 60MB original never sits in memory.
	return new Response(Readable.toWeb(file.body) as ReadableStream, {
		headers: {
			'content-type': given.film?.endsWith('.mp4') ? 'video/mp4' : photo.contentType,
			'content-length': String(file.size),
			'content-disposition': attachment(given.name),
			'cache-control': 'private, max-age=0'
		}
	});
};
