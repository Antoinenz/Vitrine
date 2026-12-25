import {
	and,
	asc,
	desc,
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	or,
	sql
} from 'drizzle-orm';
import { db } from './db';
import { photos, collections, watermarks, type Photo, type Watermark } from './db/schema';
import { keyBetween, keysAfter } from './sort-key';

/**
 * Reading the `photos` table, with trashed photographs left out.
 *
 * ## Why this is shaped differently from `collections.ts`
 *
 * Collections have one reader, enforced absolutely: ten queries, five shapes,
 * all of them "find me a collection". Photographs are not like that. Thirty
 * queries drive an upload, a processing state machine, reordering, cover
 * selection and retries, and forcing each through a wrapper would produce a
 * module of thin functions with one caller apiece — which hides the state
 * machine without making anything safer.
 *
 * So this module owns the read shapes that are actually shared, and the rule
 * for the rest is the one already used for joins: **any file that queries this
 * table must mention `photoNotTrashed`**. `photos.spec.ts` enforces it. That is
 * weaker than making the mistake impossible, and it is honest about being
 * weaker — but it does mean nobody writes a query here without the question
 * having been put in front of them.
 *
 * ## What a trashed photograph must not do
 *
 * Appear in a collection, be counted in it, be included in its ZIP, be served
 * as a rendition or an original, be offered as a portrait, or be picked up by
 * the processing worker. The last one matters more than it looks: encoding
 * renditions for something on its way to deletion wastes the scarcest resource
 * on a small machine.
 */

/** Not in the trash. Exported for the queries that live outside this module. */
export const photoNotTrashed = isNull(photos.deletedAt);

type Db = typeof db;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Runner = Db | Tx;

// ---------------------------------------------------------------- reads

/** Every live photograph in a collection, in the artist's order. */
export function listForCollection(collectionId: string, runner: Runner = db): Photo[] {
	return runner
		.select()
		.from(photos)
		.where(and(eq(photos.collectionId, collectionId), photoNotTrashed))
		.orderBy(asc(photos.sortKey))
		.all();
}

/** The same across several collections, for the artist page's stacks. */
export function listForCollections(collectionIds: string[], runner: Runner = db): Photo[] {
	if (collectionIds.length === 0) return [];
	return runner
		.select()
		.from(photos)
		.where(and(inArray(photos.collectionId, collectionIds), photoNotTrashed))
		.orderBy(asc(photos.sortKey))
		.all();
}

/** Only what has finished processing — what a ZIP can actually contain. */
export function listReadyForCollection(collectionId: string, runner: Runner = db): Photo[] {
	return runner
		.select()
		.from(photos)
		.where(and(eq(photos.collectionId, collectionId), eq(photos.status, 'ready'), photoNotTrashed))
		.orderBy(asc(photos.sortKey))
		.all();
}

/**
 * One photograph, checked against the collection it is claimed to be in.
 *
 * Every owner action addresses a photograph by id and a collection by id, and
 * this pairing is what stops a crafted request reaching into someone else's
 * collection — so it belongs in one place rather than repeated at each action.
 */
export function findInCollection(
	photoId: string,
	collectionId: string,
	runner: Runner = db
): Photo | undefined {
	return runner
		.select()
		.from(photos)
		.where(and(eq(photos.id, photoId), eq(photos.collectionId, collectionId), photoNotTrashed))
		.get();
}

/** How many live photographs a collection holds. */
export function countForCollection(collectionId: string, runner: Runner = db): number {
	const row = runner
		.select({ count: sql<number>`count(*)` })
		.from(photos)
		.where(and(eq(photos.collectionId, collectionId), photoNotTrashed))
		.get();
	return row?.count ?? 0;
}

/** What the artist needs to know about a photograph, and no visitor is told. */
export interface OwnerPhoto {
	name: string;
	bytes: number;
	/** As typed. `PhotoView.alt` falls back to the caption, which is not editable. */
	altText: string;
}

/**
 * The artist's side of a collection: every photograph's own details, how many are
 * still being processed, and which could not be, with the reason.
 */
export function ownerView(
	collectionId: string,
	runner: Runner = db
): {
	photos: Record<string, OwnerPhoto>;
	pending: number;
	failed: { id: string; name: string; bytes: number; error: string }[];
} {
	const rows = listForCollection(collectionId, runner);
	const own = (p: Photo) => ({ name: p.originalName, bytes: p.bytes, altText: p.altText });

	return {
		photos: Object.fromEntries(rows.filter((p) => p.status === 'ready').map((p) => [p.id, own(p)])),
		pending: rows.filter((p) => p.status === 'pending' || p.status === 'processing').length,
		failed: rows
			.filter((p) => p.status === 'failed')
			.map((p) => ({ id: p.id, name: p.originalName, bytes: p.bytes, error: p.error ?? '' }))
	};
}

/** Counts for several collections at once. */
export function countsForCollections(
	collectionIds: string[],
	runner: Runner = db
): Map<string, { photographs: number; videos: number }> {
	const counts = new Map<string, { photographs: number; videos: number }>();
	if (collectionIds.length === 0) return counts;

	const rows = runner
		.select({
			collectionId: photos.collectionId,
			photographs: sql<number>`sum(${photos.kind} = 'photo')`,
			videos: sql<number>`sum(${photos.kind} = 'video')`
		})
		.from(photos)
		.where(and(inArray(photos.collectionId, collectionIds), photoNotTrashed))
		.groupBy(photos.collectionId)
		.all();

	for (const { collectionId, ...count } of rows) counts.set(collectionId, count);
	return counts;
}

// ---------------------------------------------------------------- watermarks

/**
 * Photographs whose renditions do not carry the watermark they should: made
 * before it was switched on, changed or switched off.
 *
 * Nothing has to be queued when any of that happens. The mark each photograph
 * carries is written down beside it, so what is left to do is always a question
 * that can be asked, after a restart as much as before one. The usual answer is
 * none, and it is a quick one.
 *
 * Those in the trash are left until they are restored, which asks again.
 */
export function listWronglyMarked(
	{ collectionId, ownerId }: { collectionId?: string; ownerId?: string } = {},
	runner: Runner = db
): { id: string; kind: Photo['kind']; wanted: string | null }[] {
	const wanted = sql<
		string | null
	>`case when ${collections.watermark} then ${watermarks.version} end`;

	return runner
		.select({ id: photos.id, kind: photos.kind, wanted })
		.from(photos)
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		.leftJoin(watermarks, eq(watermarks.userId, collections.ownerId))
		.where(
			and(
				eq(photos.status, 'ready'),
				photoNotTrashed,
				sql`${photos.mark} is not ${wanted}`,
				collectionId ? eq(photos.collectionId, collectionId) : undefined,
				ownerId ? eq(collections.ownerId, ownerId) : undefined
			)
		)
		.orderBy(desc(collections.watermark), asc(photos.sortKey))
		.all();
}

/**
 * Whether visitors can take a collection's videos away, but not as they were
 * uploaded.
 */
const givesCopies = sql`(${collections.downloadsEnabled} or ${collections.zipEnabled})
	and (${collections.stripExifOnDownload} or ${photos.mark} is not null)`;

const rightlyMarked = sql`${photos.mark} is
	case when ${collections.watermark} then ${watermarks.version} end`;

/** Something that stops it every time would otherwise be begun for ever. */
const MOST_TRIES = 3;

/**
 * Videos that still need their full-size copy for visitors to download.
 *
 * Not before they carry the watermark they should. The copy would only have to be
 * made again.
 */
export function listCopiesToMake(collectionId?: string): string[] {
	return db
		.select({ id: photos.id })
		.from(photos)
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		.leftJoin(watermarks, eq(watermarks.userId, collections.ownerId))
		.where(
			and(
				eq(photos.kind, 'video'),
				eq(photos.status, 'ready'),
				isNull(photos.copyKey),
				lt(photos.copyTries, MOST_TRIES),
				photoNotTrashed,
				isNull(collections.deletedAt),
				givesCopies,
				rightlyMarked,
				collectionId ? eq(photos.collectionId, collectionId) : undefined
			)
		)
		.orderBy(asc(photos.createdAt))
		.all()
		.map(({ id }) => id);
}

/**
 * Photographs visitors can take away, but not as they were uploaded, whose size
 * when they do is not known yet.
 */
export function listToMeasure(): string[] {
	return db
		.select({ id: photos.id })
		.from(photos)
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		.leftJoin(watermarks, eq(watermarks.userId, collections.ownerId))
		.where(
			and(
				eq(photos.kind, 'photo'),
				eq(photos.status, 'ready'),
				photoNotTrashed,
				isNull(collections.deletedAt),
				givesCopies,
				rightlyMarked,
				sql`${photos.downloadAs} is not coalesce(${photos.mark}, '')`
			)
		)
		.orderBy(asc(photos.createdAt))
		.all()
		.map(({ id }) => id);
}

/**
 * Forgets the copies nobody can download any more, and says which files they were.
 *
 * They are as large as the originals. This is also what gives one that could not be
 * made another chance: switch the downloads off and on.
 */
export function forgetIdleCopies(): string[] {
	const idle = db
		.select({ id: photos.id, copyKey: photos.copyKey })
		.from(photos)
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		// In the trash as well, so that what comes back out of it is right.
		.where(and(or(isNotNull(photos.copyKey), gt(photos.copyTries, 0)), sql`not (${givesCopies})`))
		.all();
	for (const { id } of idle) {
		db.update(photos).set({ copyKey: null, copyTries: 0 }).where(eq(photos.id, id)).run();
	}
	return idle.flatMap(({ copyKey }) => copyKey ?? []);
}

/** The watermark a photograph should carry, or null. */
export function watermarkFor(photoId: string, runner: Runner = db): Watermark | null {
	const row = runner
		.select({ watermark: watermarks })
		.from(photos)
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		.innerJoin(watermarks, eq(watermarks.userId, collections.ownerId))
		.where(and(eq(photos.id, photoId), eq(collections.watermark, true)))
		.get();
	return row?.watermark ?? null;
}

// ---------------------------------------------------------------- trash

/** A photograph in the trash, with the collection it came from. */
export interface TrashedPhoto {
	photo: Photo;
	collectionTitle: string;
	collectionSlug: string;
	/** True when the collection is in the trash too, so restoring it alone hides it. */
	collectionTrashed: boolean;
}

/**
 * Trashed photographs an owner holds, most recently discarded first.
 *
 * The join to `collections` deliberately does **not** exclude trashed
 * collections: a photograph discarded before its collection was should still be
 * listed and restorable, and hiding it would make it look already gone. The
 * flag says which is which instead. `collections.spec.ts` exempts this file for
 * that reason.
 */
export function listTrashedForOwner(ownerId: string, runner: Runner = db): TrashedPhoto[] {
	return runner
		.select({
			photo: photos,
			collectionTitle: collections.title,
			collectionSlug: collections.slug,
			collectionDeletedAt: collections.deletedAt
		})
		.from(photos)
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		.where(and(eq(collections.ownerId, ownerId), isNotNull(photos.deletedAt)))
		.orderBy(desc(photos.deletedAt))
		.all()
		.map((row) => ({
			photo: row.photo,
			collectionTitle: row.collectionTitle,
			collectionSlug: row.collectionSlug,
			collectionTrashed: row.collectionDeletedAt !== null
		}));
}

/** A trashed photograph the owner holds, for restoring or purging it. */
export function findTrashedForOwner(
	ownerId: string,
	photoId: string,
	runner: Runner = db
): Photo | undefined {
	const row = runner
		.select({ photo: photos })
		.from(photos)
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		.where(
			and(eq(photos.id, photoId), eq(collections.ownerId, ownerId), isNotNull(photos.deletedAt))
		)
		.get();
	return row?.photo;
}

/** Trashed photographs discarded before the given moment, for purging. */
export function listTrashedBefore(cutoff: Date, runner: Runner = db): Photo[] {
	return runner
		.select()
		.from(photos)
		.where(and(isNotNull(photos.deletedAt), lte(photos.deletedAt, cutoff)))
		.all();
}

/**
 * Moves photographs to the trash.
 *
 * Takes a list, because the reason this exists is selecting several at once —
 * and doing it in one statement means a bulk delete cannot half-succeed.
 *
 * A photograph that is a collection's cover is quietly un-set as cover: the
 * collection would otherwise point at something nobody can see, and the stack
 * would fall back to a blank frame with no explanation.
 */
export function moveToTrash(collectionId: string, photoIds: string[], runner: Runner = db): number {
	if (photoIds.length === 0) return 0;

	const affected = runner
		.select({ id: photos.id })
		.from(photos)
		.where(
			and(inArray(photos.id, photoIds), eq(photos.collectionId, collectionId), photoNotTrashed)
		)
		.all();

	if (affected.length === 0) return 0;

	runner
		.update(photos)
		.set({ deletedAt: new Date() })
		.where(
			and(
				inArray(
					photos.id,
					affected.map((p) => p.id)
				),
				eq(photos.collectionId, collectionId)
			)
		)
		.run();

	const collection = runner
		.select({ coverPhotoId: collections.coverPhotoId })
		.from(collections)
		.where(eq(collections.id, collectionId))
		.get();

	if (collection?.coverPhotoId && affected.some((p) => p.id === collection.coverPhotoId)) {
		runner
			.update(collections)
			.set({ coverPhotoId: null, updatedAt: new Date() })
			.where(eq(collections.id, collectionId))
			.run();
	}

	return affected.length;
}

/**
 * Restores a trashed photograph to the collection it came from.
 *
 * To the place it had, too, unless something took it. A new photograph's sort
 * key is minted from the last *live* one, so trashing the last photograph and
 * uploading another gives both the same key. Two photographs sharing one can
 * never have anything put between them, so the restored one steps in just after.
 */
export function restoreFromTrash(ownerId: string, photoId: string, runner: Runner = db): boolean {
	const photo = findTrashedForOwner(ownerId, photoId, runner);
	if (!photo) return false;

	const from = runner
		.select({ sortKey: photos.sortKey })
		.from(photos)
		.where(
			and(
				eq(photos.collectionId, photo.collectionId),
				gte(photos.sortKey, photo.sortKey),
				photoNotTrashed
			)
		)
		.orderBy(asc(photos.sortKey))
		.all()
		.map((p) => p.sortKey);

	const sortKey =
		from[0] === photo.sortKey
			? keyBetween(photo.sortKey, from.find((key) => key > photo.sortKey) ?? null)
			: photo.sortKey;

	runner.update(photos).set({ deletedAt: null, sortKey }).where(eq(photos.id, photoId)).run();
	return true;
}

/**
 * Moves a photograph between two others, either of which may be null at an end.
 *
 * Returns false when the neighbours are no longer in the order the page showed,
 * which means the page is out of date.
 */
export function placeBetween(
	collectionId: string,
	photoId: string,
	beforeId: string | null,
	afterId: string | null,
	runner: Runner = db
): boolean {
	const keyOf = (id: string | null) =>
		id ? (findInCollection(id, collectionId, runner)?.sortKey ?? null) : null;

	/**
	 * Neighbours with the same key leave no room between them, and reloading does
	 * not help: every attempt to put something there would fail for ever. So the
	 * collection is numbered afresh, in the order it is already shown in.
	 */
	const clash = keyOf(beforeId);
	if (clash !== null && clash === keyOf(afterId)) {
		const shown = listForCollection(collectionId, runner);
		const keys = keysAfter(null, shown.length);
		shown.forEach((p, i) =>
			runner.update(photos).set({ sortKey: keys[i] }).where(eq(photos.id, p.id)).run()
		);
	}

	const before = keyOf(beforeId);
	const after = keyOf(afterId);
	if (before !== null && after !== null && before >= after) return false;

	runner
		.update(photos)
		.set({ sortKey: keyBetween(before, after) })
		.where(and(eq(photos.id, photoId), eq(photos.collectionId, collectionId), photoNotTrashed))
		.run();
	return true;
}

/** Saves a photograph's words. False when it is not in this collection. */
export function describePhoto(
	collectionId: string,
	photoId: string,
	words: { caption: string; altText: string },
	runner: Runner = db
): boolean {
	if (!findInCollection(photoId, collectionId, runner)) return false;
	runner.update(photos).set(words).where(eq(photos.id, photoId)).run();
	return true;
}

/** Removes a photograph's row. The caller is responsible for its files. */
export function deletePhotoRow(photoId: string, runner: Runner = db): void {
	runner.delete(photos).where(eq(photos.id, photoId)).run();
}

/**
 * Whether any other row still points at the same stored file.
 *
 * Originals are content-addressed, so the same photograph uploaded twice is
 * stored once and referenced twice. Unlinking it while another row still needs
 * it would blank that other photograph.
 *
 * Trashed rows count as references: their file has to survive until they are
 * purged too, or restoring one would bring back a record with nothing behind it.
 */
export function storageKeyStillUsed(
	storageKey: string,
	exceptPhotoId: string,
	runner: Runner = db
): boolean {
	const row = runner
		.select({ id: photos.id })
		.from(photos)
		.where(and(eq(photos.storageKey, storageKey), sql`${photos.id} <> ${exceptPhotoId}`))
		.get();
	return !!row;
}
