import { error, json } from '@sveltejs/kit';
import { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db';
import { photos } from '$lib/server/db/schema';
import { requireOwnerApi } from '$lib/server/guards';
import {
	appendPart,
	deletePart,
	DiskFullError,
	MisplacedPartError,
	partSize,
	PartBusyError,
	requireRoomFor,
	UploadTooLargeError
} from '$lib/server/storage';
import { kindOf, limitOf, UPLOAD_ID } from '$lib/server/uploads';

/**
 * A large file, a piece at a time.
 *
 * `GET` says how much of it is here, `PUT` adds the next piece, and the last word
 * is a `POST` to the collection it is for, which is the same one a small file is
 * sent to whole. Until then it belongs to nothing.
 *
 * Kept under the id of whoever is sending it as well as its own, so that nobody
 * can add to somebody else's file by naming it.
 */
function partOf(event: { locals: App.Locals; params: { id: string } }) {
	const user = requireOwnerApi(event.locals);
	if (!UPLOAD_ID.test(event.params.id)) error(400, 'Malformed upload id');
	return `${user.id}-${event.params.id}`;
}

/** Asked before the first piece too, so a file that is not wanted is never sent. */
export const GET: RequestHandler = async (event) => {
	const part = partOf(event);

	// Finished, and the answer that said so was lost on the way back. Not limited
	// to `photoNotTrashed`: sending it again would not bring it out of the trash.
	const done = db
		.select({ bytes: photos.bytes })
		.from(photos)
		.where(eq(photos.id, event.params.id))
		.get();
	if (done) return json({ size: done.bytes });

	const total = Number(event.url.searchParams.get('of'));
	kindOf(event.url.searchParams.get('type') ?? '', total);
	const size = await partSize(part);
	try {
		await requireRoomFor(total - size);
	} catch (err) {
		if (err instanceof DiskFullError) error(507, err.message);
		throw err;
	}
	return json({ size });
};

export const PUT: RequestHandler = async (event) => {
	const part = partOf(event);
	const offset = Number(event.url.searchParams.get('offset'));
	if (!Number.isSafeInteger(offset) || offset < 0) error(400, 'Malformed offset');

	const kind = kindOf(event.request.headers.get('content-type') ?? '', offset);
	if (!event.request.body) error(400, 'Empty request body');

	try {
		await requireRoomFor(Number(event.request.headers.get('content-length') ?? 0));
		const body = Readable.fromWeb(event.request.body as never);
		return json({ size: await appendPart(part, offset, body, limitOf(kind)) });
	} catch (err) {
		// Not a failure. Whoever is sending goes on from where it says.
		if (err instanceof MisplacedPartError) return json({ size: err.size }, { status: 409 });
		if (err instanceof PartBusyError) error(503, err.message);
		if (err instanceof UploadTooLargeError) error(413, err.message);
		if (err instanceof DiskFullError) error(507, err.message);
		throw err;
	}
};

/** Given up on. */
export const DELETE: RequestHandler = async (event) => {
	await deletePart(partOf(event));
	return new Response(null, { status: 204 });
};
