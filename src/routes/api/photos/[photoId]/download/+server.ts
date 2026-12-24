import { error } from '@sveltejs/kit';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { readFile, stat } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db';
import { photos, collections } from '$lib/server/db/schema';
import { originalPath } from '$lib/server/storage';
import { collectionAccess } from '$lib/server/access';
import { forDownload } from '$lib/server/images/process';
import { notTrashed } from '$lib/server/collections';
import { photoNotTrashed } from '$lib/server/photo-store';
import { markFor } from '$lib/server/marks';
import { attachment, withExtension } from '$lib/server/http';

/**
 * Downloads a single photograph's original file.
 *
 * Gated server-side on both collection access and the artist's download
 * setting. A hidden button is not access control: this endpoint is reachable
 * directly, so it re-checks rather than trusting that the viewer only shows the
 * link when downloads are on.
 */
export const GET: RequestHandler = async ({ params, locals, cookies }) => {
	const row = db
		.select({ photo: photos, collection: collections })
		.from(photos)
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		// Trashed work is not downloadable, whoever still has the id.
		.where(and(eq(photos.id, params.photoId), notTrashed, photoNotTrashed))
		.get();

	if (!row) error(404);

	const { photo, collection } = row;
	const isOwner = locals.user?.id === collection.ownerId;

	if (collectionAccess(collection, locals, cookies) !== 'granted') error(404);
	// The owner can always retrieve their own originals; everyone else needs the
	// setting enabled. 404 rather than 403 keeps the response uniform with a
	// collection that isn't visible at all.
	if (!collection.downloadsEnabled && !isOwner) error(404);

	const path = originalPath(photo.storageKey);

	let info;
	try {
		info = await stat(path);
	} catch {
		error(404);
	}

	// The stored filename is a content hash, which would be a baffling thing to
	// find in a downloads folder, so the original upload name is restored.
	const name = photo.originalName || 'photo.jpg';

	/**
	 * When the artist has asked for it, metadata is stripped on the way out.
	 * That means re-encoding, so the file is no longer bit-identical to what was
	 * uploaded — the honest cost of not handing out GPS coordinates. It also
	 * means buffering, so it is only done when actually requested.
	 *
	 * The same goes for a watermark, except that the artist gets their own work
	 * back without one.
	 */
	const mark = isOwner ? null : markFor(collection);
	if (collection.stripExifOnDownload || mark) {
		const cleaned = await forDownload(await readFile(path), mark);
		return new Response(new Uint8Array(cleaned), {
			headers: {
				'content-type': 'image/jpeg',
				'content-length': String(cleaned.length),
				// Re-encoded as JPEG whatever it was, so a PNG must not keep its name.
				'content-disposition': attachment(withExtension(name, '.jpg')),
				'cache-control': 'private, no-store'
			}
		});
	}

	// Streamed, so a 60MB original never sits in memory.
	return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
		headers: {
			'content-type': photo.contentType,
			'content-length': String(info.size),
			'content-disposition': attachment(name),
			'cache-control': 'private, max-age=0'
		}
	});
};
