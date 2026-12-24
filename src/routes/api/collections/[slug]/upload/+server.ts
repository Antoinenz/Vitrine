import { error, json } from '@sveltejs/kit';
import { Readable } from 'node:stream';
import { and, desc, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db';
import { photos } from '$lib/server/db/schema';
import { requireOwnerApi, requireOwnedCollectionBySlug } from '$lib/server/guards';
import {
	DiskFullError,
	requireRoomFor,
	storeOriginal,
	UploadTooLargeError
} from '$lib/server/storage';
import { keyBetween } from '$lib/server/sort-key';
import { schedule } from '$lib/server/images/worker';
import { READS_HEIC } from '$lib/server/images/process';
import { MAX_UPLOAD_BYTES } from '$lib/server/config';
import { findOwnedById, updateCollection } from '$lib/server/collections';
import { photoNotTrashed } from '$lib/server/photo-store';

/**
 * Receives one photo per request, as a raw body.
 *
 * Deliberately not a multipart form. A raw body streams straight from the
 * socket to disk without a parser holding any of it in memory, and one request
 * per file gives the browser real per-file progress plus the ability to retry a
 * single failure out of a batch of sixty. The filename rides in the query
 * string since there's no form field to carry it.
 *
 * The browser may name the upload with an `id`, which becomes the photograph's.
 * A connection can drop after the photograph is safe and before the answer gets
 * back, and the only thing the browser can do about that is send it again. The
 * second time it is recognised, instead of becoming a second photograph.
 *
 * Addressed by slug, like its `download` sibling, because the caller is now the
 * public collection page — where the slug is in the URL and the id appears
 * nowhere.
 */

const ACCEPTED = new Set([
	'image/jpeg',
	'image/png',
	'image/webp',
	'image/avif',
	'image/tiff',
	'image/heic',
	'image/heif'
]);

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const POST: RequestHandler = async (event) => {
	const user = requireOwnerApi(event.locals);
	const collection = requireOwnedCollectionBySlug(user.id, event.params.slug);

	const filename = event.url.searchParams.get('name')?.trim();
	if (!filename) error(400, 'Missing file name');

	const id = event.url.searchParams.get('id') ?? crypto.randomUUID();
	if (!UUID.test(id)) error(400, 'Malformed upload id');

	const contentType = event.request.headers.get('content-type') ?? '';
	const type = contentType.split(';')[0].trim().toLowerCase();
	if (!ACCEPTED.has(type)) {
		error(415, `Unsupported image type: ${contentType || 'unknown'}`);
	}

	// Said now, by name. Accepting it only meant a photograph that uploaded
	// perfectly and then failed out of sight with a message about codecs.
	if (!READS_HEIC && (type === 'image/heic' || type === 'image/heif')) {
		error(415, 'HEIC photographs can’t be read. Export it as a JPEG and upload that.');
	}

	/**
	 * Reject an oversized upload from its declared length before reading the
	 * body, so we don't spend disk and time on something we'll discard. The
	 * header is client-controlled, so `storeOriginal` enforces the real limit
	 * again as bytes actually arrive.
	 */
	const declared = Number(event.request.headers.get('content-length') ?? 0);
	if (declared > MAX_UPLOAD_BYTES) {
		error(413, `File is larger than the ${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)}MB limit`);
	}

	if (!event.request.body) error(400, 'Empty request body');

	let stored;
	try {
		await requireRoomFor(declared);
		stored = await storeOriginal(
			Readable.fromWeb(event.request.body as never),
			filename,
			MAX_UPLOAD_BYTES
		);
	} catch (err) {
		if (err instanceof UploadTooLargeError) error(413, err.message);
		if (err instanceof DiskFullError) error(507, err.message);
		if (err instanceof Error && /empty/i.test(err.message)) error(400, 'File is empty');
		throw err;
	}

	const outcome = db.transaction((tx) => {
		const already = tx
			.select({ collectionId: photos.collectionId })
			.from(photos)
			.where(eq(photos.id, id))
			.get();
		if (already) return already.collectionId === collection.id ? 'repeat' : 'taken';

		// Appended to the end of the collection, in the order files were sent.
		const last = tx
			.select({ sortKey: photos.sortKey })
			.from(photos)
			.where(and(eq(photos.collectionId, collection.id), photoNotTrashed))
			.orderBy(desc(photos.sortKey))
			.limit(1)
			.get();

		tx.insert(photos)
			.values({
				id,
				collectionId: collection.id,
				storageKey: stored.storageKey,
				originalName: filename,
				contentType,
				bytes: stored.bytes,
				crc32: stored.crc32,
				sortKey: keyBetween(last?.sortKey ?? null, null),
				status: 'pending'
			})
			.run();

		/**
		 * The first photo uploaded becomes the cover until the artist picks one.
		 *
		 * Asked again here rather than read from the collection loaded above, which
		 * is as old as the upload is long. Three files go up at once, and all three
		 * saw an empty collection, so the last to finish took the cover, even from
		 * one the artist had chosen in the meantime.
		 */
		const cover = findOwnedById(user.id, collection.id, tx)?.coverPhotoId;
		updateCollection(collection.id, cover ? {} : { coverPhotoId: id }, tx);
		return 'added';
	});

	if (outcome === 'taken') error(409, 'That upload id belongs to another photograph');
	if (outcome === 'repeat') return json({ id, bytes: stored.bytes, deduplicated: true });

	// Renditions are generated in the background; the response returns as soon as
	// the bytes are safely on disk so a batch upload isn't gated on encoding.
	schedule();

	return json({ id, bytes: stored.bytes, deduplicated: stored.deduplicated }, { status: 201 });
};
