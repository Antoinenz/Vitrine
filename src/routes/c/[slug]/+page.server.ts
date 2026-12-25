import { error, fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';
import { galleryOwner } from '$lib/server/owner';
import { db } from '$lib/server/db';
import { METADATA_FIELDS, profiles, type Collection } from '$lib/server/db/schema';
import { collectionAccess } from '$lib/server/access';
import { loadCollectionPhotos } from '$lib/server/photos';
import { findBySlug, updateCollection } from '$lib/server/collections';
import {
	describePhoto,
	findInCollection,
	moveToTrash as movePhotosToTrash,
	ownerView,
	placeBetween
} from '$lib/server/photo-store';
import { ALT_LENGTH, CAPTION_LENGTH } from '$lib/caption';
import { copiesLeft, markingLeft, retryPhoto, schedule } from '$lib/server/images/worker';
import { canProcessVideo } from '$lib/server/images/video';
import { findWatermark } from '$lib/server/marks';
import { requireEditor, requireOwnedCollectionBySlug } from '$lib/server/guards';
import { CollectionInputError, saveSettings } from '$lib/server/actions/collection';
import { trash, TRASH_RETENTION_DAYS } from '$lib/server/actions/trash';

/**
 * What the settings and the photographs' own dialogs are filled in with.
 *
 * Built only for the artist, rather than hidden from everybody else in the
 * markup: file names, failures and which metadata is being withheld are all
 * things a visitor must never receive.
 */
function editing(collection: Collection) {
	return {
		datedAt: collection.datedAt?.toISOString().slice(0, 10) ?? '',
		stripExifOnDownload: collection.stripExifOnDownload,
		metadataFields: collection.metadataFields,
		allMetadataFields: METADATA_FIELDS,
		// Only whether there is one. The hash itself never leaves the server.
		hasPassword: !!collection.passwordHash,
		watermark: collection.watermark,
		marking: markingLeft({ collectionId: collection.id }),
		copying: copiesLeft(collection.id),
		takesVideos: canProcessVideo(),
		hasWatermark: !!findWatermark(collection.ownerId),
		coverPhotoId: collection.coverPhotoId,
		trashRetentionDays: TRASH_RETENTION_DAYS,
		...ownerView(collection.id)
	};
}

export const load: PageServerLoad = async ({ params, locals, cookies, url }) => {
	const owner = galleryOwner();
	if (!owner) error(404);

	const collection = findBySlug(owner.id, params.slug);

	// 404 rather than 403 for a missing *or* forbidden collection, so probing
	// slugs can't distinguish "private" from "doesn't exist".
	if (!collection) error(404);

	const access = collectionAccess(collection, locals, cookies);
	if (access === 'denied') error(404);
	if (access === 'locked') {
		redirect(303, `/c/${collection.slug}/unlock?next=${encodeURIComponent(url.pathname)}`);
	}

	const mayEdit = !!locals.user;
	const profile = db.select().from(profiles).where(eq(profiles.userId, owner.id)).get();

	return {
		collection: {
			id: collection.id,
			slug: collection.slug,
			title: collection.title,
			description: collection.description,
			visibility: collection.visibility,
			downloadsEnabled: collection.downloadsEnabled,
			zipEnabled: collection.zipEnabled,
			publishedAt: collection.publishedAt
		},
		photos: loadCollectionPhotos(collection),
		artist: {
			name: profile?.displayName ?? '',
			accentColor: profile?.accentColor ?? '#1c1917'
		},
		mayEdit,
		owner: mayEdit ? editing(collection) : null
	};
};

/** Who is asking and for what, checked again by every action below. */
function owned({
	locals,
	params,
	url
}: {
	locals: App.Locals;
	params: { slug: string };
	url: URL;
}) {
	const user = requireEditor(locals, url.pathname);
	return { user, collection: requireOwnedCollectionBySlug(user.id, params.slug) };
}

const gone = () =>
	fail(404, { scope: 'photos', message: 'That photograph is not in this collection.' });

/**
 * Owner actions on the collection's own page.
 *
 * The page is public, so every one of them establishes ownership again rather
 * than trusting that the controls were only rendered for the artist. A hidden
 * button is not access control.
 */
export const actions: Actions = {
	settings: async (event) => {
		const { user, collection } = owned(event);

		let slug: string;
		try {
			({ slug } = await saveSettings(user, collection.id, await event.request.formData()));
		} catch (err) {
			if (err instanceof CollectionInputError) {
				return fail(400, { scope: 'settings', message: err.message });
			}
			throw err;
		}

		// In case the watermark or the downloads were switched on or off.
		schedule();

		// The page it was sent from is no longer there.
		if (slug !== collection.slug) redirect(303, `/c/${slug}`);
		return { scope: 'settings', saved: true };
	},

	/**
	 * Moves a photograph between two others.
	 *
	 * The browser names the neighbours rather than a position, so the server writes
	 * one key instead of renumbering, and two tabs cannot disagree about what the
	 * fifth photograph is.
	 */
	reorder: async (event) => {
		const { collection } = owned(event);
		const data = await event.request.formData();
		const photoId = String(data.get('id') ?? '');
		if (!findInCollection(photoId, collection.id)) return gone();

		// In one transaction, because it may have to renumber the whole collection.
		const placed = db.transaction((tx) =>
			placeBetween(
				collection.id,
				photoId,
				String(data.get('before') ?? '') || null,
				String(data.get('after') ?? '') || null,
				tx
			)
		);
		if (!placed) {
			return fail(409, {
				scope: 'photos',
				message: 'The order changed somewhere else. This is how it is now.'
			});
		}

		updateCollection(collection.id, {});
		return { scope: 'photos' };
	},

	describe: async (event) => {
		const { collection } = owned(event);
		const data = await event.request.formData();
		const words = (name: string, most: number) =>
			String(data.get(name) ?? '')
				// A form sends the ends of lines the way Windows writes them.
				.replaceAll('\r\n', '\n')
				.trim()
				.slice(0, most);

		const saved = describePhoto(collection.id, String(data.get('photoId') ?? ''), {
			caption: words('caption', CAPTION_LENGTH),
			altText: words('altText', ALT_LENGTH)
		});
		return saved ? { scope: 'photos' } : gone();
	},

	retry: async (event) => {
		const { collection } = owned(event);
		const photoId = String((await event.request.formData()).get('photoId') ?? '');
		if (!findInCollection(photoId, collection.id)) return gone();

		retryPhoto(photoId);
		return { scope: 'photos' };
	},

	trashPhotos: async (event) => {
		const { collection } = owned(event);

		/**
		 * Ids arrive as one field rather than repeated ones, so a selection of any
		 * size is a single form submission and the whole discard either happens or
		 * does not.
		 */
		const ids = String((await event.request.formData()).get('ids') ?? '')
			.split(',')
			.map((id) => id.trim())
			.filter(Boolean);

		if (ids.length === 0) return fail(400, { scope: 'photos', message: 'Nothing was selected.' });

		// Scoped to this collection inside the query, so a crafted request cannot
		// reach a photograph that is not on this page.
		const trashed = movePhotosToTrash(collection.id, ids);
		if (trashed === 0) {
			return fail(404, { scope: 'photos', message: 'Those photographs are no longer here.' });
		}

		return { scope: 'photos', trashed };
	},

	setCover: async (event) => {
		const { collection } = owned(event);
		const photoId = String((await event.request.formData()).get('photoId') ?? '');
		if (!findInCollection(photoId, collection.id)) return gone();

		updateCollection(collection.id, { coverPhotoId: photoId });
		return { scope: 'photos', cover: true };
	},

	/** Moved, not destroyed. Nothing is deleted until the trash is emptied. */
	trash: async (event) => {
		const { user, collection } = owned(event);
		trash(user.id, collection.id);
		redirect(303, '/');
	}
};
