import { error } from '@sveltejs/kit';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { stat } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db';
import { derivatives, photos, collections } from '$lib/server/db/schema';
import { derivativePath } from '$lib/server/storage';
import { collectionAccess } from '$lib/server/access';
import { notTrashed } from '$lib/server/collections';
import { photoNotTrashed } from '$lib/server/photo-store';

/**
 * Serves a generated rendition, e.g. `/i/<photoId>/1280.webp`.
 *
 * Access is re-checked here, not just on the page that links to the image.
 * Otherwise a private collection would be one guessed image URL away from
 * being public, and images are exactly what someone probing would want.
 */

const FORMAT_TYPES: Record<string, string> = {
	avif: 'image/avif',
	webp: 'image/webp',
	jpeg: 'image/jpeg',
	jpg: 'image/jpeg'
};

export const GET: RequestHandler = async ({ params, locals, cookies, request, url }) => {
	const match = /^(\d{1,5})\.([a-z]{3,4})$/.exec(params.size);
	if (!match) error(404);

	const width = Number(match[1]);
	const format = match[2];
	const contentType = FORMAT_TYPES[format];
	if (!contentType) error(404);

	const row = db
		.select({ derivative: derivatives, mark: photos.mark, collection: collections })
		.from(derivatives)
		.innerJoin(photos, eq(derivatives.photoId, photos.id))
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		.where(
			and(
				eq(derivatives.photoId, params.photoId),
				eq(derivatives.width, width),
				eq(derivatives.format, format === 'jpg' ? 'jpeg' : (format as 'avif' | 'webp' | 'jpeg')),
				// A trashed collection stops serving its photographs, not just its
				// page — and a discarded photograph stops being served on its own.
				notTrashed,
				photoNotTrashed
			)
		)
		.get();

	if (!row) error(404);

	// A locked collection is treated as not-found for images: returning 401 would
	// confirm the photo exists to anyone enumerating ids.
	if (collectionAccess(row.collection, locals, cookies) !== 'granted') error(404);

	const path = derivativePath(row.derivative.storageKey);

	let info;
	try {
		info = await stat(path);
	} catch {
		// Row exists but the file is gone — the derivative was cleared without the
		// database catching up. 404 rather than a 500 stack trace.
		error(404);
	}

	/**
	 * Renditions are immutable: the same original encoded the same way, with the
	 * watermark the URL names, so a given URL's picture never changes. That makes a long, immutable cache safe
	 * and keeps a large grid from re-requesting on every navigation.
	 */
	const etag = `"${row.derivative.id}"`;
	/**
	 * A shared cache answers without asking us, so it may only hold what anyone
	 * may see. Unlisted work is out, and so is a *public* collection with a share
	 * password: visibility says it is listed, not that it is open.
	 *
	 * `s-maxage` keeps even open work on a short lead at the CDN. A visitor's
	 * browser can keep its copy for ever, since the bytes never change, but a
	 * photograph that is trashed or made private has to stop being served, and
	 * the CDN only finds out when it asks again. That costs one 304 an hour.
	 */
	const open = row.collection.visibility === 'public' && !row.collection.passwordHash;
	const lasting = open
		? 'public, max-age=31536000, s-maxage=3600, immutable'
		: 'private, max-age=3600';
	/**
	 * Not where the address says one watermark and the picture has another, which
	 * happens to a page that was already open when it changed. Kept under that
	 * address, it would be wrong for as long as the cache lasts.
	 */
	const cacheControl =
		(url.searchParams.get('m') ?? '') === (row.mark ?? '') ? lasting : 'private, no-cache';

	if (request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers: { etag, 'cache-control': cacheControl } });
	}

	return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
		headers: {
			'content-type': contentType,
			'content-length': String(info.size),
			etag,
			'cache-control': cacheControl
		}
	});
};
