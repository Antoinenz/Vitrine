import { and, asc, eq } from 'drizzle-orm';
import { db } from './db';
import { collections, derivatives, photos, profiles } from './db/schema';
import { notTrashed } from './collections';
import { photoNotTrashed, type Runner } from './photo-store';
import { renditionUrl, smallest } from './photos';

export interface Portrait {
	/** The smallest rendition there is, as a URL. */
	src: string;
	/** The same file, for the site icon to be cut from. */
	storageKey: string;
	derivativeId: string;
	/**
	 * Whether a stranger's browser can load `src`. The image route asks who may
	 * see the collection, so a portrait whose collection has since been made
	 * private or given a password is a broken picture for everyone but the artist,
	 * who is the one person who would never see it broken.
	 */
	open: boolean;
}

/**
 * The artist's portrait, when there is one that can still be shown.
 *
 * The profile only remembers a photograph's id, and a lot can happen to a
 * photograph after it is chosen. Everything that shows the portrait asks here,
 * so that the page and the site icon agree on whether it is still there.
 */
export function findPortrait(userId: string, runner: Runner = db): Portrait | null {
	const rows = runner
		.select({
			id: derivatives.id,
			photoId: derivatives.photoId,
			width: derivatives.width,
			format: derivatives.format,
			storageKey: derivatives.storageKey,
			mark: photos.mark,
			visibility: collections.visibility,
			passwordHash: collections.passwordHash
		})
		.from(profiles)
		.innerJoin(photos, and(eq(profiles.avatarPhotoId, photos.id), photoNotTrashed))
		.innerJoin(collections, and(eq(photos.collectionId, collections.id), notTrashed))
		.innerJoin(derivatives, eq(derivatives.photoId, photos.id))
		.where(eq(profiles.userId, userId))
		.orderBy(asc(derivatives.width))
		.all();

	const file = smallest(rows);
	if (!file) return null;

	return {
		src: renditionUrl({ id: file.photoId, mark: file.mark }, file),
		storageKey: file.storageKey,
		derivativeId: file.id,
		open: file.visibility !== 'private' && !file.passwordHash
	};
}
