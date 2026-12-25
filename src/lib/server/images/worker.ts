import { readFile } from 'node:fs/promises';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { db } from '../db';
import { photos, derivatives, type Photo } from '../db/schema';
import { IMAGE_FORMATS, WORKER_CONCURRENCY } from '../config';
import {
	copyKey,
	derivativeKey,
	derivativePath,
	filmKey,
	writeFilm,
	deleteDerivative,
	deleteDerivatives,
	exists,
	requireRoomFor,
	writeDerivative
} from '../storage';
import { hasOriginal, withOriginal } from '../originals';
import { sendSoon } from '../moving';
import { remade } from '../downloads';
import { processImage, renderOne, widthsFor } from './process';
import { readable } from './heic';
import { extractExif } from './exif';
import { copyExtension, makeCopy, makeFilm, posterOf, probe } from './video';
import type { Mark } from './mark';
import {
	forgetIdleCopies,
	listCopiesToMake,
	listToMeasure,
	listWronglyMarked,
	photoNotTrashed,
	watermarkFor
} from '../photo-store';

/**
 * Background generation of renditions.
 *
 * An in-process queue, with its state persisted in `photos.status` rather than
 * held only in memory. That choice is deliberate: requiring Redis and a
 * separate worker process to resize images would be the single heaviest
 * operational burden in an app whose premise is that one person can run it on a
 * cheap VPS.
 *
 * Durability comes from the database. `status` is the queue: a row is `pending`
 * until picked up, `processing` while in flight, then `ready` or `failed`. If
 * the process dies mid-encode, `requeueInterrupted()` at startup returns
 * anything stranded in `processing` to `pending`, so work resumes rather than
 * being silently lost.
 */

/** Written beside a video that was being made when the server stopped. */
const INTERRUPTED = 'interrupted';

let running = 0;
let scheduled = false;

/**
 * Returns `processing` rows to `pending`.
 *
 * Only ever called at startup, when by definition nothing is in flight — so any
 * row still marked `processing` belongs to a previous, dead process.
 *
 * Trashed rows too. They will not be processed while they are in the trash, but
 * one left at `processing` would still be there when it was restored, and stay
 * "Processing…" for ever.
 */
export function requeueInterrupted(): number {
	const stranded = and(eq(photos.status, 'processing'), ne(photos.kind, 'video'));
	const videos = and(eq(photos.status, 'processing'), eq(photos.kind, 'video'));

	/**
	 * A video gets one more try. Making one takes more memory than anything else
	 * here, and on a small machine that can be what stopped the server. Picked up
	 * at every start, it would stop it at every start.
	 */
	const again = db
		.update(photos)
		.set({ status: 'failed', error: 'The server stopped twice while working on this video' })
		.where(and(videos, eq(photos.error, INTERRUPTED)))
		.returning({ id: photos.id })
		.all();
	if (again.length > 0) {
		console.error('[vitrine] Gave up on a video the server has now stopped on twice.');
	}

	const back = (error: string | null, which: typeof stranded) =>
		db
			.update(photos)
			.set({ status: 'pending', error })
			.where(which)
			.returning({ id: photos.id })
			.all().length;
	return back(null, stranded) + back(INTERRUPTED, videos);
}

/**
 * Queues photographs whose renditions have gone from disk.
 *
 * `derivatives/` is documented as disposable: leave it out of a backup, or
 * delete it after changing `IMAGE_FORMATS`, and it is made again from the
 * originals. The database has no idea that happened, and goes on calling every
 * photograph ready while each one answers 404. So it is checked at startup.
 *
 * Only where the original is still there. With that gone as well there is
 * nothing to make a rendition from, and the likelier explanation is a disk that
 * is not mounted, which is no reason to mark a whole gallery as failed.
 */
export async function requeueMissing(): Promise<number> {
	const keys = new Map<string, string[]>();
	for (const row of db
		.select({ photoId: derivatives.photoId, storageKey: derivatives.storageKey })
		.from(derivatives)
		.all()) {
		const list = keys.get(row.photoId) ?? [];
		list.push(row.storageKey);
		keys.set(row.photoId, list);
	}

	const ready = db
		.select({
			id: photos.id,
			storageKey: photos.storageKey,
			videoKey: photos.videoKey,
			copyKey: photos.copyKey
		})
		.from(photos)
		.where(eq(photos.status, 'ready'))
		.all();

	let requeued = 0;
	for (const photo of ready) {
		if (photo.copyKey && !(await exists(derivativePath(photo.copyKey)))) {
			db.update(photos)
				.set({ copyKey: null, copyTries: 0 })
				.where(and(eq(photos.id, photo.id), eq(photos.copyKey, photo.copyKey)))
				.run();
		}

		const files = keys.get(photo.id) ?? [];
		const all = photo.videoKey ? [...files, photo.videoKey] : files;
		const present = await Promise.all(all.map((key) => exists(derivativePath(key))));
		if (files.length > 0 && present.every(Boolean)) continue;
		if (!(await hasOriginal(photo.storageKey))) continue;

		db.update(photos)
			.set({ status: 'pending', error: null })
			.where(and(eq(photos.id, photo.id), eq(photos.status, 'ready')))
			.run();
		requeued++;
	}
	return requeued;
}

/**
 * Makes the full-width rendition for photographs processed before there was one.
 *
 * Not by queueing them again. A photograph being processed is not shown, and an
 * upgrade should not take half the gallery down while it works through it. What
 * they already have goes on being served, and this is added beside it.
 *
 * One at a time, behind anything the artist is uploading. Nobody is waiting.
 */
export async function addFullWidths(): Promise<number> {
	const ready = db
		.select({
			id: photos.id,
			storageKey: photos.storageKey,
			width: photos.width,
			mark: photos.mark
		})
		.from(photos)
		// A video has had one from the start, and its original is not a picture.
		.where(and(eq(photos.status, 'ready'), eq(photos.kind, 'photo')))
		.all();

	let added = 0;
	for (const photo of ready) {
		const width = widthsFor(photo.width ?? 0).at(-1);
		if (!width) continue;

		const has = db
			.select({ width: derivatives.width, format: derivatives.format })
			.from(derivatives)
			.where(eq(derivatives.photoId, photo.id))
			.all();
		// Only in formats it already comes in. After a change of `IMAGE_FORMATS`
		// one lone size of the new one would be all a browser had to choose from.
		const missing = IMAGE_FORMATS.filter(
			(format) =>
				has.some((d) => d.format === format) &&
				!has.some((d) => d.format === format && d.width >= width)
		);
		if (missing.length === 0) continue;

		// About to be made again at every size anyway, with another watermark.
		const mark = watermarkFor(photo.id);
		if ((mark?.version ?? null) !== photo.mark) continue;

		try {
			// Opened once here, or a HEIC would be decoded again for every format.
			const original = await withOriginal(photo.storageKey, async (path) =>
				readable(await readFile(path))
			);
			for (const format of missing) {
				const made = await renderOne(original, width, format, mark);
				const key = derivativeKey(photo.id, made.width, format, photo.mark);
				const bytes = await writeDerivative(key, made.data);

				const kept = db.transaction((tx) => {
					const still = tx
						.select({ mark: photos.mark })
						.from(photos)
						.where(eq(photos.id, photo.id))
						.get();
					if (!still) return 'gone';
					if (still.mark !== photo.mark) return 'replaced';
					tx.insert(derivatives)
						.values({
							id: crypto.randomUUID(),
							photoId: photo.id,
							width: made.width,
							height: made.height,
							format,
							storageKey: key,
							bytes
						})
						.onConflictDoNothing()
						.run();
					return 'kept';
				});
				if (kept === 'gone') await deleteDerivatives(photo.id);
				if (kept === 'replaced') await deleteDerivative(key);
			}
			added++;
		} catch (err) {
			// It is still shown as it was. The next start tries again.
			console.error(`[vitrine] Could not make the full width of photo ${photo.id}:`, err);
		}
	}
	return added;
}

/**
 * The video being worked on, if there is one.
 *
 * One at a time, however many photographs are allowed. Two would each take twice
 * as long, in twice the memory. And while it is being made, which can take
 * minutes, photographs go past it.
 */
const filming = new Set<string>();

/**
 * Claims the next queued photo.
 *
 * The select and the update run in one transaction so two concurrent workers
 * can't claim the same row — SQLite serialises write transactions, so the
 * second sees the row already marked `processing`.
 */
function claimNext(): string | null {
	return db.transaction((tx) => {
		const next = tx
			.select({ id: photos.id, kind: photos.kind })
			.from(photos)
			.where(
				and(
					eq(photos.status, 'pending'),
					photoNotTrashed,
					filming.size > 0 ? eq(photos.kind, 'photo') : undefined
				)
			)
			.orderBy(asc(photos.createdAt))
			.limit(1)
			.get();

		if (!next) return null;

		tx.update(photos).set({ status: 'processing' }).where(eq(photos.id, next.id)).run();
		if (next.kind === 'video') filming.add(next.id);
		return next.id;
	});
}

/** Being made again with another watermark right now. */
const marking = new Set<string>();

/** Could not be, and with which one, so that it is not tried for ever. */
const unmarkable = new Map<string, string | null>();

const wronglyMarked = (where?: Parameters<typeof listWronglyMarked>[0]) =>
	listWronglyMarked(where).filter(
		({ id, wanted }) => !unmarkable.has(id) || unmarkable.get(id) !== wanted
	);

/** How many photographs are still being given their watermark, or losing it. */
export function markingLeft(where: { collectionId?: string; ownerId?: string }): number {
	return wronglyMarked(where).length;
}

/**
 * The next photograph that carries the wrong watermark, or none where it should.
 *
 * Only once nothing is waiting to be processed. These are on show already, and
 * what has just been uploaded is not.
 */
function claimWronglyMarked(): string | null {
	const next = wronglyMarked().find(
		({ id, kind }) => !marking.has(id) && !(kind === 'video' && filming.size > 0)
	);
	if (next?.kind === 'video') filming.add(next.id);
	return next?.id ?? null;
}

/** The full-size copy being made, which can be told to stop. */
let copying: AbortController | null = null;

/** How many videos do not have their full-size copy to download yet. */
export function copiesLeft(collectionId: string): number {
	return listCopiesToMake(collectionId).length;
}

/**
 * Whether a copy is in the way of a video that nobody can watch yet, or that is
 * shown with the wrong watermark.
 */
function videoWaits(): boolean {
	const pending = db
		.select({ id: photos.id })
		.from(photos)
		.where(and(eq(photos.status, 'pending'), eq(photos.kind, 'video'), photoNotTrashed))
		.limit(1)
		.get();
	return !!pending || wronglyMarked().some(({ kind }) => kind === 'video');
}

/**
 * The next video to make a full-size copy of, once there is nothing else to do.
 *
 * It takes longer than anything else here. Until it is there, what visitors
 * download is the film they have been watching.
 */
function claimCopy(): string | null {
	for (const key of forgetIdleCopies()) void deleteDerivative(key);
	if (filming.size > 0) return null;

	const [id] = listCopiesToMake();
	if (!id) return null;
	// Counted first. If this is what stops the server, nobody can count it later.
	db.update(photos)
		.set({ copyTries: sql`${photos.copyTries} + 1` })
		.where(eq(photos.id, id))
		.run();
	filming.add(id);
	copying = new AbortController();
	return id;
}

async function copyOne(photoId: string, { signal }: AbortController): Promise<void> {
	const photo = db
		.select()
		.from(photos)
		.where(and(eq(photos.id, photoId), photoNotTrashed))
		.get();
	const mark = watermarkFor(photoId);
	if (!photo || (mark?.version ?? null) !== photo.mark) return;

	const key = copyKey(photoId, copyExtension(photo.storageKey, mark), mark?.version);
	try {
		await withOriginal(photo.storageKey, async (path) => {
			await requireRoomFor(photo.bytes * 2);
			const found = await probe(path);
			await writeFilm(key, (to) => makeCopy(path, to, found, mark, signal));
		});
	} catch (err) {
		if (!signal.aborted) throw err;
		// It was asked to make way, which is not a failure.
		db.update(photos)
			.set({ copyTries: photo.copyTries - 1 })
			.where(eq(photos.id, photoId))
			.run();
		return;
	}

	const kept = db
		.update(photos)
		.set({ copyKey: key, copyTries: 0 })
		// Unless it has been given another watermark, or is gone altogether.
		.where(and(eq(photos.id, photoId), sql`${photos.mark} is ${photo.mark}`))
		.returning({ id: photos.id })
		.get();
	if (!kept) await deleteDerivative(key);
}

/** The photograph being measured, and those that could not be. */
let measuring: string | null = null;
const unmeasurable = new Set<string>();

/**
 * The next photograph to find the download size of, when there is nothing else at
 * all to do.
 *
 * It is made again for that and thrown away: keeping them would take as much room
 * as the originals do.
 */
function claimToMeasure(): string | null {
	if (measuring || filming.size > 0) return null;
	measuring = listToMeasure().find((id) => !unmeasurable.has(id)) ?? null;
	return measuring;
}

async function measureOne(photoId: string): Promise<void> {
	const photo = db
		.select()
		.from(photos)
		.where(and(eq(photos.id, photoId), photoNotTrashed))
		.get();
	const mark = watermarkFor(photoId);
	// Asked for again if it is about to carry another watermark.
	if (photo && (mark?.version ?? null) === photo.mark) await remade(photo, mark);
}

async function processPhoto(path: string, mark: Mark | null) {
	const buffer = await readFile(path);
	const [processed, { exif }] = await Promise.all([
		processImage(buffer, mark),
		extractExif(buffer)
	]);
	return { processed, exif, film: null };
}

/** The film, and its poster, which from there on is a photograph like any other. */
async function processVideo(photo: Photo, path: string, mark: Mark | null) {
	const found = await probe(path);
	const processed = await processImage(await posterOf(path, found), mark);

	const key = filmKey(photo.id, mark?.version);
	await writeFilm(key, (to) => makeFilm(path, to, found, mark));
	return { processed, exif: found.exif, film: { key, duration: found.duration } };
}

/**
 * Makes a photograph's renditions, or makes them again.
 *
 * Also how a watermark is put on and taken off. The photograph stays on show
 * while that happens: the new files have names of their own, and one transaction
 * changes over from the old ones.
 */
async function processOne(photoId: string): Promise<void> {
	const photo = db
		.select()
		.from(photos)
		.where(and(eq(photos.id, photoId), photoNotTrashed))
		.get();
	if (!photo) {
		// Trashed since it was claimed. Back in the queue, where it waits until it
		// is restored; left at `processing`, nothing would ever pick it up again.
		db.update(photos).set({ status: 'pending' }).where(eq(photos.id, photoId)).run();
		return;
	}

	const mark = watermarkFor(photoId);
	const { processed, exif, film } = await withOriginal(photo.storageKey, async (path) =>
		photo.kind === 'video' ? processVideo(photo, path, mark) : processPhoto(path, mark)
	);

	const rows = await Promise.all(
		processed.renditions.map(async (r) => {
			const key = derivativeKey(photoId, r.width, r.format, mark?.version);
			const bytes = await writeDerivative(key, r.data);
			return {
				id: crypto.randomUUID(),
				photoId,
				width: r.width,
				height: r.height,
				format: r.format,
				storageKey: key,
				bytes
			};
		})
	);

	// Files are on disk before the transaction, so the database only ever claims
	// a rendition exists once it actually does.
	const kept = db.transaction((tx) => {
		// Encoding takes seconds, and the trash can be emptied during them.
		if (!tx.select({ id: photos.id }).from(photos).where(eq(photos.id, photoId)).get()) {
			return null;
		}

		const replaced = tx
			.select({ storageKey: derivatives.storageKey })
			.from(derivatives)
			.where(eq(derivatives.photoId, photoId))
			.all()
			.map((d) => d.storageKey);
		if (photo.videoKey) replaced.push(photo.videoKey);
		if (photo.copyKey) replaced.push(photo.copyKey);

		// Clearing first makes reprocessing idempotent — otherwise a re-run would
		// collide with the unique (photo, width, format) index.
		tx.delete(derivatives).where(eq(derivatives.photoId, photoId)).run();
		if (rows.length) tx.insert(derivatives).values(rows).run();

		tx.update(photos)
			.set({
				width: processed.width,
				height: processed.height,
				thumbhash: processed.thumbhash,
				dominantColor: processed.dominantColor,
				exif,
				mark: mark?.version ?? null,
				duration: film?.duration ?? null,
				videoKey: film?.key ?? null,
				// Made after this, from the same original.
				copyKey: null,
				copyTries: 0,
				status: 'ready',
				error: null
			})
			.where(eq(photos.id, photoId))
			.run();
		return replaced;
	});

	// The purge removed the files it could see. These were written after it.
	if (!kept) return deleteDerivatives(photoId);

	const current = new Set([...rows.map((r) => r.storageKey), film?.key]);
	for (const storageKey of kept) {
		if (!current.has(storageKey)) await deleteDerivative(storageKey);
	}

	// Only what is new. The rest is wherever it was put, and stays there.
	if (!photo.width) sendSoon(photo.storageKey);
}

async function drain(): Promise<void> {
	scheduled = false;
	if (copying && videoWaits()) copying.abort();

	while (running < WORKER_CONCURRENCY) {
		const queued = claimNext();
		const marked = queued ? null : claimWronglyMarked();
		const copied = queued || marked ? null : claimCopy();
		const measured = queued || marked || copied ? null : claimToMeasure();
		const photoId = queued ?? marked ?? copied ?? measured;
		if (!photoId) return;

		running++;
		if (marked) marking.add(photoId);
		const work = copied
			? copyOne(photoId, copying!)
			: measured
				? measureOne(photoId)
				: processOne(photoId);
		void work
			.catch((err: unknown) => {
				const message = err instanceof Error ? err.message : String(err);
				if (copied) {
					// Visitors get the film instead. Tried again, a few times.
					console.error(`[vitrine] Could not make a full-size copy of ${photoId}: ${message}`);
					return;
				}
				if (measured) {
					// Its download button gives the name alone.
					console.error(`[vitrine] Could not measure the download of ${photoId}: ${message}`);
					unmeasurable.add(photoId);
					return;
				}
				if (!queued) {
					// It is still shown as it was. Remembered until the next start, or
					// until the watermark changes.
					console.error(`[vitrine] Could not change the watermark on ${photoId}: ${message}`);
					unmarkable.set(photoId, watermarkFor(photoId)?.version ?? null);
					return;
				}
				console.error(`[vitrine] Failed to process photo ${photoId}: ${message}`);
				// Recorded rather than retried: a file that isn't a valid image will
				// fail identically forever, and an endless retry loop would bury the
				// queue. The admin UI surfaces this so it can be re-tried deliberately.
				db.update(photos)
					.set({ status: 'failed', error: message.slice(0, 500) })
					.where(eq(photos.id, photoId))
					.run();
			})
			.finally(() => {
				running--;
				marking.delete(photoId);
				filming.delete(photoId);
				if (copied) copying = null;
				if (measured) measuring = null;
				// A slot freed up; there may be more waiting.
				schedule();
			});
	}
}

/** Asks the worker to look for something to do. Cheap and safe to call often. */
export function schedule(): void {
	if (scheduled) return;
	scheduled = true;
	// Defers to the next tick so a request handler that enqueues several photos
	// returns before encoding starts competing for CPU.
	setTimeout(() => void drain(), 0);
}

/** Called once at startup. */
export function startWorker(): void {
	const requeued = requeueInterrupted();
	if (requeued > 0) {
		console.log(`[vitrine] Requeued ${requeued} photo(s) interrupted by a restart.`);
	}
	schedule();

	// Not waited for: it looks at every file in the gallery, and the server can
	// answer requests in the meantime.
	requeueMissing()
		.then(async (missing) => {
			if (missing > 0) {
				console.log(`[vitrine] Making renditions again for ${missing} photo(s) missing them.`);
				schedule();
			}
			const added = await addFullWidths();
			if (added > 0) console.log(`[vitrine] Added the full width of ${added} photo(s).`);
		})
		.catch((err: unknown) => console.error('[vitrine] Could not check for renditions:', err));
}

/** Re-queues a failed photo, for a manual retry from the admin UI. */
export function retryPhoto(photoId: string): void {
	db.update(photos).set({ status: 'pending', error: null }).where(eq(photos.id, photoId)).run();
	schedule();
}
