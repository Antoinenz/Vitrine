import { error } from '@sveltejs/kit';
import { createReadStream } from 'node:fs';
import { once } from 'node:events';
import { Readable } from 'node:stream';
// archiver 8 is pure ESM and exports format classes rather than the callable
// factory older versions had; `import archiver from 'archiver'` fails to build.
import { ZipArchive } from 'archiver';
import type { RequestHandler } from './$types';
import type { Photo } from '$lib/server/db/schema';
import { derivativePath, exists } from '$lib/server/storage';
import { collectionToDownload, handOut, remade, type HandOut } from '$lib/server/downloads';
import { hasOriginal, openOriginal } from '$lib/server/originals';
import { rateLimit, LIMITS } from '$lib/server/rate-limit';
import { listReadyForCollection } from '$lib/server/photo-store';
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
export const GET: RequestHandler = async (event) => {
	const { collection, terms, base } = collectionToDownload(event.params.slug, event);

	/**
	 * Building an archive reads every original from disk, so it is markedly more
	 * expensive than any other request. Rate limited per address to stop one
	 * client queueing several at once and starving everyone else.
	 */
	const limit = rateLimit(`zip:${event.getClientAddress()}`, LIMITS.zip.limit, LIMITS.zip.windowMs);
	if (!limit.allowed) {
		error(429, `Too many downloads. Try again in ${limit.retryAfterSeconds} seconds.`);
	}

	const rows = listReadyForCollection(collection.id);
	if (rows.length === 0) error(404, 'This collection has no photographs to download.');

	const archive = new ZipArchive({ store: true });

	/**
	 * Filenames are numbered in display order and rebuilt from the collection
	 * title, so an unzipped folder reads the way the gallery does rather than
	 * as a pile of content hashes. Path separators are stripped because an entry
	 * name containing `../` is a directory-traversal write on extraction — the
	 * "zip slip" class of bug, exploited on the *recipient's* machine.
	 */
	const pad = String(rows.length).length;
	const seen = new Set<string>();
	const entries: { photo: Photo; file: HandOut; name: string }[] = [];

	let index = 0;
	for (const photo of rows) {
		const file = await handOut(photo, terms);
		if (!file) continue;

		index++;
		const own = file.name.replace(/[/\\]/g, '_').replace(/^\.+/, '');
		const ext = own.includes('.') ? own.slice(own.lastIndexOf('.')) : '.jpg';

		let name = `${base}/${String(index).padStart(pad, '0')}${ext}`;
		// Defensive: duplicate entry names make some extractors silently drop files.
		while (seen.has(name)) name = `${base}/${String(index).padStart(pad, '0')}-${seen.size}${ext}`;
		seen.add(name);

		entries.push({ photo, file, name });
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
		for (const { photo, file, name } of entries) {
			const { film } = file;
			// A row whose file has gone missing shouldn't abort the whole archive. Looked
			// for one at a time, because in a bucket each is a request of its own.
			if (!(await (film ? exists(derivativePath(film)) : hasOriginal(photo.storageKey)))) continue;

			if (film) {
				body = createReadStream(derivativePath(film));
			} else if (file.remake) {
				body = Readable.from(chunks(await remade(photo, terms.mark)));
			} else {
				const original = await openOriginal(photo.storageKey);
				if (!original) throw new Error(`${photo.storageKey} is not there any more`);
				body = original.body;
			}
			// The visitor may have cancelled in the meantime.
			if (archive.destroyed) return void body.destroy();

			// An error in one is an error in the whole, and somebody has to hear it.
			body.once('error', (err) => archive.destroy(err));
			const written = once(archive, 'entry');
			archive.append(body, { name, date: photo.createdAt });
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
