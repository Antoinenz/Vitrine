import { error } from '@sveltejs/kit';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db';
import { photos, collections } from '$lib/server/db/schema';
import { derivativePath } from '$lib/server/storage';
import { collectionAccess } from '$lib/server/access';
import { notTrashed } from '$lib/server/collections';
import { photoNotTrashed } from '$lib/server/photo-store';
import { mediaCaching, rangeOf } from '$lib/server/http';

/**
 * Serves the film behind a video.
 *
 * Its own route rather than one more size, for the sake of ranges: a player asks
 * for the file a piece at a time, and Safari will not play one that cannot be had
 * that way. Who may see it is asked again here, for the reasons given in
 * `[size]`.
 */
export const GET: RequestHandler = async ({ params, locals, cookies, request, url }) => {
	const row = db
		.select({ photo: photos, collection: collections })
		.from(photos)
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		.where(
			and(
				eq(photos.id, params.photoId),
				eq(photos.status, 'ready'),
				isNotNull(photos.videoKey),
				notTrashed,
				photoNotTrashed
			)
		)
		.get();

	if (!row || collectionAccess(row.collection, locals, cookies) !== 'granted') error(404);

	const path = derivativePath(row.photo.videoKey!);
	const info = await stat(path).catch(() => error(404));

	// Which file it is, down to when it was made: it can be made again.
	const etag = `"${row.photo.id}-${row.photo.mark ?? 'film'}-${Math.round(info.mtimeMs)}"`;
	const headers: Record<string, string> = {
		etag,
		'cache-control': mediaCaching(row.collection, row.photo.mark, url.searchParams.get('m')),
		'accept-ranges': 'bytes'
	};
	if (request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers });
	}

	// The rest of a file that has since been made again is not the rest of it.
	const same = [null, etag].includes(request.headers.get('if-range'));
	const range = same ? rangeOf(request.headers.get('range'), info.size) : null;
	if (range === 'outside') {
		return new Response(null, {
			status: 416,
			headers: { ...headers, 'content-range': `bytes */${info.size}` }
		});
	}

	const { start, end } = range ?? { start: 0, end: info.size - 1 };
	return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, {
		status: range ? 206 : 200,
		headers: {
			...headers,
			'content-type': 'video/mp4',
			'content-length': String(end - start + 1),
			...(range ? { 'content-range': `bytes ${start}-${end}/${info.size}` } : {})
		}
	});
};
