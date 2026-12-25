import { error, type Cookies } from '@sveltejs/kit';
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { db } from './db';
import { collections, photos, type Collection, type Photo } from './db/schema';
import { collectionAccess } from './access';
import { findBySlug, notTrashed } from './collections';
import { withExtension } from './http';
import { forDownload } from './images/process';
import type { Mark } from './images/mark';
import { markFor } from './marks';
import { withOriginal } from './originals';
import { galleryOwner } from './owner';
import { photoNotTrashed } from './photo-store';
import { slugify } from './slug';
import { derivativePath, exists } from './storage';

/**
 * What somebody who presses Download is given: whether they may have it, which
 * file it is, what it is called and how large.
 *
 * Asked in two ways, by the download itself and by the few words that say what it
 * will be, and those have to agree.
 */

type Asking = { locals: App.Locals; cookies: Cookies };

/**
 * The photograph being asked for, or a 404.
 *
 * A hidden button is not access control: the address is reachable directly, so
 * this checks again rather than trusting that the link was only shown when
 * downloads are on. And 404 rather than 403, so that the answer is the same as
 * for a collection that isn't visible at all.
 */
export function photoToDownload(photoId: string, { locals, cookies }: Asking) {
	const row = db
		.select({ photo: photos, collection: collections })
		.from(photos)
		.innerJoin(collections, eq(photos.collectionId, collections.id))
		// Trashed work is not downloadable, whoever still has the id.
		.where(and(eq(photos.id, photoId), notTrashed, photoNotTrashed))
		.get();
	if (!row || collectionAccess(row.collection, locals, cookies) !== 'granted') error(404);

	// Whoever works on the gallery can always have their own files back.
	const mayEdit = !!locals.user;
	if (!row.collection.downloadsEnabled && !mayEdit) error(404);
	return { photo: row.photo, terms: termsFor(row.collection, mayEdit) };
}

/** The collection somebody asks for all of, or a 404. */
export function collectionToDownload(slug: string, { locals, cookies }: Asking) {
	const owner = galleryOwner();
	const collection = owner && findBySlug(owner.id, slug);
	if (!collection || collectionAccess(collection, locals, cookies) !== 'granted') error(404);

	const mayEdit = !!locals.user;
	if (!collection.zipEnabled && !mayEdit) error(404);
	return {
		collection,
		terms: termsFor(collection, mayEdit),
		/** The folder inside, and the name of the ZIP. */
		base: slugify(collection.title) || 'collection'
	};
}

/** In what way a file may leave. */
export interface Terms {
	/** The artist gets their own work back without one. */
	mark: Mark | null;
	/** Whether a photograph is made again on the way out. */
	change: boolean;
	mayEdit: boolean;
}

function termsFor(collection: Collection, mayEdit: boolean): Terms {
	const mark = mayEdit ? null : markFor(collection);
	return { mark, change: collection.stripExifOnDownload || !!mark, mayEdit };
}

/**
 * The file a visitor downloads for a video whose original they may not have,
 * because it is without the watermark or says where it was taken.
 *
 * The full-size copy, or until there is one, the film they have been watching.
 * Neither has anything in it that it should not.
 */
async function videoToHandOut(photo: Photo): Promise<string | null> {
	if (photo.copyKey && (await exists(derivativePath(photo.copyKey)))) return photo.copyKey;
	return photo.videoKey;
}

export interface HandOut {
	/** The name it was uploaded with, and the extension of what it is now. */
	name: string;
	/** A video that was made earlier, in place of the original. */
	film: string | null;
	/** Whether it is made again as a JPEG, by `remade`. */
	remake: boolean;
}

/** Which file somebody gets on these terms, or null when there is none for them. */
export async function handOut(photo: Photo, terms: Terms): Promise<HandOut | null> {
	// The stored filename is a content hash, which would be a baffling thing to
	// find in a downloads folder, so the original upload name is restored.
	const name = photo.originalName || 'photo.jpg';

	/**
	 * A video is not made again for each visitor. That takes minutes, and has been
	 * done. The artist's own is what they uploaded.
	 */
	if (photo.kind === 'video' && terms.change && !terms.mayEdit) {
		const film = await videoToHandOut(photo);
		return film ? { name: withExtension(name, extname(film)), film, remake: false } : null;
	}

	// A JPEG whatever it was, so a PNG must not keep its name.
	return terms.change && photo.kind === 'photo'
		? { name: withExtension(name, '.jpg'), film: null, remake: true }
		: { name, film: null, remake: false };
}

/**
 * A photograph made again to be handed out, without its metadata and with the
 * watermark if there is one.
 *
 * Its size is only known once that has been done, so it is written down.
 */
export async function remade(photo: Photo, mark: Mark | null): Promise<Buffer> {
	const made = await withOriginal(photo.storageKey, async (path) =>
		forDownload(await readFile(path), mark)
	);

	// Only of what visitors get. The artist's own is without the watermark.
	const as = mark?.version ?? '';
	if (as === (photo.mark ?? '')) {
		db.update(photos)
			.set({ downloadBytes: made.length, downloadAs: as })
			.where(eq(photos.id, photo.id))
			.run();
	}
	return made;
}

/** How large it is, or null for a photograph that has not been made like that yet. */
export async function sizeOf(photo: Photo, file: HandOut, { mark }: Terms): Promise<number | null> {
	if (file.film) return (await stat(derivativePath(file.film)).catch(() => null))?.size ?? null;
	if (!file.remake) return photo.bytes;
	return photo.downloadAs === (mark?.version ?? '') ? photo.downloadBytes : null;
}

/** Said beside a download button. Not kept: the artist can change what is given. */
export function aboutFile(name: string, bytes: number | null): Response {
	return Response.json({ name, bytes }, { headers: { 'cache-control': 'private, no-store' } });
}
