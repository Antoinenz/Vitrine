import { error, json } from '@sveltejs/kit';
import { Readable } from 'node:stream';
import { and, desc, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db';
import { photos } from '$lib/server/db/schema';
import { requireOwnerApi, requireOwnedCollectionBySlug } from '$lib/server/guards';
import {
	DiskFullError,
	partSize,
	requireRoomFor,
	storeOriginal,
	storeParts,
	UploadTooLargeError
} from '$lib/server/storage';
import { keyBetween } from '$lib/server/sort-key';
import { schedule } from '$lib/server/images/worker';
import { kindOf, limitOf, UPLOAD_ID } from '$lib/server/uploads';
import { findOwnedById, updateCollection } from '$lib/server/collections';
import { photoNotTrashed } from '$lib/server/photo-store';

/**
 * Receives one photograph or video per request, as a raw body.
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
 * A large file has arrived already, a piece at a time (see `api/uploads`). Then
 * there is no body, and `parts` says how many bytes there should be.
 *
 * Addressed by slug, like its `download` sibling, because the caller is now the
 * public collection page — where the slug is in the URL and the id appears
 * nowhere.
 */

const TAKEN = 'That upload id belongs to another photograph';

/** The collection a photograph with this id is in already. */
const existing = (id: string, runner: Pick<typeof db, 'select'> = db) =>
	runner.select({ collectionId: photos.collectionId }).from(photos).where(eq(photos.id, id)).get()
		?.collectionId;

export const POST: RequestHandler = async (event) => {
	const user = requireOwnerApi(event.locals);
	const collection = requireOwnedCollectionBySlug(user.id, event.params.slug);

	const filename = event.url.searchParams.get('name')?.trim();
	if (!filename) error(400, 'Missing file name');

	const id = event.url.searchParams.get('id') ?? crypto.randomUUID();
	if (!UPLOAD_ID.test(id)) error(400, 'Malformed upload id');

	/**
	 * Refused from its declared type and length before reading the body, so we
	 * don't spend disk and time on something we'll discard. The header is
	 * client-controlled, so the limit is enforced again as bytes actually arrive.
	 */
	const contentType = event.request.headers.get('content-type') ?? '';
	const parts = event.url.searchParams.get('parts');
	const declared = Number(parts ?? event.request.headers.get('content-length') ?? 0);
	const kind = kindOf(contentType, declared);

	let stored;
	try {
		if (parts !== null) {
			// Everything has arrived already, unless this is the second time of asking
			// and it has been stored as well.
			const part = `${user.id}-${id}`;
			if (existing(id)) {
				if (existing(id) !== collection.id) error(409, TAKEN);
				return json({ id, bytes: declared, deduplicated: true });
			}
			if ((await partSize(part)) !== declared) error(425, 'Some of the file is missing');
			stored = await storeParts(part, filename);
		} else {
			if (!event.request.body) error(400, 'Empty request body');
			await requireRoomFor(declared);
			stored = await storeOriginal(
				Readable.fromWeb(event.request.body as never),
				filename,
				limitOf(kind)
			);
		}
	} catch (err) {
		if (err instanceof UploadTooLargeError) error(413, err.message);
		if (err instanceof DiskFullError) error(507, err.message);
		if (err instanceof Error && /empty/i.test(err.message)) error(400, 'File is empty');
		throw err;
	}

	const outcome = db.transaction((tx) => {
		const already = existing(id, tx);
		if (already) return already === collection.id ? 'repeat' : 'taken';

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
				kind,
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

	if (outcome === 'taken') error(409, TAKEN);
	if (outcome === 'repeat') return json({ id, bytes: stored.bytes, deduplicated: true });

	// Renditions are generated in the background; the response returns as soon as
	// the bytes are safely on disk so a batch upload isn't gated on encoding.
	schedule();

	return json({ id, bytes: stored.bytes, deduplicated: stored.deduplicated }, { status: 201 });
};
