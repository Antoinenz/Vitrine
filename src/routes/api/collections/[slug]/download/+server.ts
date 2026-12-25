import { error } from '@sveltejs/kit';
import { createReadStream } from 'node:fs';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
// archiver 8 is pure ESM and exports format classes rather than the callable
// factory older versions had; `import archiver from 'archiver'` fails to build.
import { ZipArchive } from 'archiver';
import { and, asc, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { galleryOwner } from '$lib/server/owner';
import { db } from '$lib/server/db';
import { photos } from '$lib/server/db/schema';
import { derivativePath, exists } from '$lib/server/storage';
import { videoToHandOut } from '$lib/server/downloads';
import { hasOriginal, openOriginal, withOriginal } from '$lib/server/originals';
import { collectionAccess } from '$lib/server/access';
import { rateLimit, LIMITS } from '$lib/server/rate-limit';
import { slugify } from '$lib/server/slug';
import { findBySlug } from '$lib/server/collections';
import { photoNotTrashed } from '$lib/server/photo-store';
import { forDownload } from '$lib/server/images/process';
import { markFor } from '$lib/server/marks';
import { attachment } from '$lib/server/http';

/** A buffer in pieces small enough for a stream to pause between them. */
function* chunks(buffer: Buffer, size = 64 * 1024) {
	for (let at = 0; at < buffer.length; at += size) yield buffer.subarray(at, at + size);
}

/**
 * Streams an entire collection as a ZIP.
 *
 * Entries are **stored, not deflated**. JPEG, WebP and AVIF are already
 * compressed, so deflating them spends CPU to save roughly nothing — on a small
 * VPS that difference decides whether one download saturates the box. Storing
 * also means the archive streams out at disk speed.
 *
 * Entries are appended as they're read, so memory stays flat whether the
 * collection holds ten photographs or a thousand.
 */
export const GET: RequestHandler = async ({ params, locals, cookies, getClientAddress }) => {
	const owner = galleryOwner();
	if (!owner) error(404);

	const collection = findBySlug(owner.id, params.slug);

	if (!collection) error(404);

	// Whoever works on the gallery gets the files as they were uploaded.
	const mayEdit = !!locals.user;
	if (collectionAccess(collection, locals, cookies) !== 'granted') error(404);
	// Re-checked server-side: this endpoint is reachable directly, so hiding the
	// button on the page would not be access control.
	if (!collection.zipEnabled && !mayEdit) error(404);

	/**
	 * Building an archive reads every original from disk, so it is markedly more
	 * expensive than any other request. Rate limited per address to stop one
	 * client queueing several at once and starving everyone else.
	 */
	const limit = rateLimit(`zip:${getClientAddress()}`, LIMITS.zip.limit, LIMITS.zip.windowMs);
	if (!limit.allowed) {
		error(429, `Too many downloads. Try again in ${limit.retryAfterSeconds} seconds.`);
	}

	const rows = db
		.select()
		.from(photos)
		.where(and(eq(photos.collectionId, collection.id), eq(photos.status, 'ready'), photoNotTrashed))
		.orderBy(asc(photos.sortKey))
		.all();

	if (rows.length === 0) error(404, 'This collection has no photographs to download.');

	const archive = new ZipArchive({ store: true });

	/**
	 * Filenames are numbered in display order and rebuilt from the collection
	 * title, so an unzipped folder reads the way the gallery does rather than
	 * as a pile of content hashes. Path separators are stripped because an entry
	 * name containing `../` is a directory-traversal write on extraction — the
	 * "zip slip" class of bug, exploited on the *recipient's* machine.
	 */
	const base = slugify(collection.title) || 'collection';
	const pad = String(rows.length).length;
	const seen = new Set<string>();
	// The artist gets their own work back without the watermark.
	const mark = mayEdit ? null : markFor(collection);
	const change = collection.stripExifOnDownload || !!mark;
	type Entry = {
		film: string | null;
		original: string;
		name: string;
		date: Date;
		reencode: boolean;
	};
	const entries: Entry[] = [];

	let index = 0;
	for (const photo of rows) {
		// A video that has to be without its metadata, or with a watermark, is not
		// made here: that takes minutes, and has been done.
		const film = photo.kind === 'video' && change && !mayEdit ? await videoToHandOut(photo) : null;
		const reencode = change && photo.kind === 'photo';

		index++;
		const original = photo.originalName.replace(/[/\\]/g, '_').replace(/^\.+/, '');
		// Stripped and watermarked photographs are re-encoded as JPEG, whatever they were.
		const own = original.includes('.') ? original.slice(original.lastIndexOf('.')) : '.jpg';
		const ext = film ? extname(film) : reencode ? '.jpg' : own;

		let name = `${base}/${String(index).padStart(pad, '0')}${ext}`;
		// Defensive: duplicate entry names make some extractors silently drop files.
		while (seen.has(name)) name = `${base}/${String(index).padStart(pad, '0')}-${seen.size}${ext}`;
		seen.add(name);

		entries.push({ film, original: photo.storageKey, name, date: photo.createdAt, reencode });
	}

	/**
	 * Produces the entries while the response streams.
	 *
	 * "Remove metadata from downloads" has to hold here as much as on a single
	 * photograph. It did not: the ZIP carried untouched originals, GPS included,
	 * for a collection whose artist had ticked the box to prevent exactly that.
	 *
	 * That, and a watermark, means holding a re-encoded photograph in memory, so
	 * those are made one at a time, each waiting for the last to be written out. They go in as
	 * streams because the archive does not hold a *buffer* back for a slow reader:
	 * given buffers it would re-encode the whole collection into memory at once,
	 * however slowly the visitor was downloading it.
	 */
	let body: Readable | undefined;
	async function fill() {
		for (const { film, original, name, date, reencode } of entries) {
			// A row whose file has gone missing shouldn't abort the whole archive. Looked
			// for one at a time, because in a bucket each is a request of its own.
			if (!(await (film ? exists(derivativePath(film)) : hasOriginal(original)))) continue;

			if (film) {
				body = createReadStream(derivativePath(film));
			} else if (reencode) {
				const cleaned = await withOriginal(original, async (path) =>
					forDownload(await readFile(path), mark)
				);
				body = Readable.from(chunks(cleaned));
			} else {
				const file = await openOriginal(original);
				if (!file) throw new Error(`${original} is not there any more`);
				body = file.body;
			}
			// The visitor may have cancelled in the meantime.
			if (archive.destroyed) return void body.destroy();

			// An error in one is an error in the whole, and somebody has to hear it.
			body.once('error', (err) => archive.destroy(err));
			const written = once(archive, 'entry');
			archive.append(body, { name, date });
			await written;
		}
		await archive.finalize();
	}

	/**
	 * A failure part way through cannot become an error page, because the headers
	 * have gone. Destroying the archive breaks the download off, which the
	 * browser reports, rather than ending it neatly and leaving a ZIP with
	 * photographs quietly missing.
	 */
	archive.on('error', (err: Error) => {
		console.error(`[vitrine] ZIP of ${collection.slug} failed: ${err.message}`);
	});
	fill().catch((err: Error) => archive.destroy(err));
	// Whoever stops half way leaves a file open, or a bucket sending.
	archive.once('close', () => body?.destroy());

	/**
	 * No Content-Length: the exact size is computable for a stored archive, but
	 * only if every entry's CRC and size are emitted up front. That optimisation
	 * (which would give the browser a real progress bar rather than a spinner)
	 * is worth doing once there is a test asserting predicted length matches the
	 * bytes actually written — guessing it wrong truncates the download.
	 */
	return new Response(Readable.toWeb(archive) as ReadableStream, {
		headers: {
			'content-type': 'application/zip',
			'content-disposition': attachment(`${base}.zip`),
			'cache-control': 'private, no-store'
		}
	});
};
