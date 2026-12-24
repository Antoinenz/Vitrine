import { fail } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';
import { galleryOwner } from '$lib/server/owner';
import { db } from '$lib/server/db';
import { profiles } from '$lib/server/db/schema';
import { toPhotoViews } from '$lib/server/photos';
import { findPortrait } from '$lib/server/portrait';
import { isListed } from '$lib/server/access';
import { requireAdmin, requireEditor } from '$lib/server/guards';
import { collectionOrder } from '$lib/server/collection-order';
import {
	createCollection,
	renameCollection,
	setVisibility,
	reorderCollection,
	CollectionInputError
} from '$lib/server/actions/collection';
import type { Visibility } from '$lib/server/db/schema';
import { trash } from '$lib/server/actions/trash';
import {
	avatarCandidates,
	loadProfile,
	saveProfile,
	ProfileInputError
} from '$lib/server/actions/profile';
import { atLeast } from '$lib/roles';
import { listForOwner } from '$lib/server/collections';
import { listForCollections } from '$lib/server/photo-store';

/** How many photos make up the visual stack for each collection. */
const STACK_DEPTH = 4;

export const load: PageServerLoad = async ({ locals }) => {
	// Single-artist install: the first account is the owner whose page this is.
	// `owner_id` already exists throughout, so serving several artists later is a
	// routing change rather than a migration.
	const owner = galleryOwner();
	if (!owner)
		return { profile: null, collections: [], mayEdit: false, owner: null, portrait: null };

	const profile = db.select().from(profiles).where(eq(profiles.userId, owner.id)).get();

	// The artist sees it even where visitors cannot, so that a portrait whose
	// collection was made private still shows in the editor it is changed from.
	const chosen = findPortrait(owner.id);
	const portrait = chosen?.open ? chosen.src : null;
	const editing = () => ({
		profile: loadProfile(owner.id),
		candidates: avatarCandidates(owner.id),
		portraitSrc: chosen?.src ?? null
	});

	// Newest work first, by when it was photographed rather than uploaded.
	// `collectionDate()` explains the fallback chain.
	const all = listForOwner(owner.id, collectionOrder(profile?.collectionOrder));

	/**
	 * Only public collections are listed. Unlisted ones stay reachable by URL but
	 * must never appear here — that distinction is the whole point of the state.
	 * The owner sees their private and unlisted work too, so the page doubles as
	 * a preview of their own site.
	 */
	const mayEdit = !!locals.user;
	const mayManage = !!locals.user && atLeast(locals.user.role, 'admin');
	const visible = all.filter((c) => isListed(c) || mayEdit);
	if (visible.length === 0) {
		return {
			profile: profile ?? null,
			collections: [],
			mayEdit,
			/**
			 * Carried here too, and this is the case that matters most: an install
			 * with nothing in it is exactly when the artist needs the create button,
			 * and returning early without this would leave the empty page with no
			 * way forward.
			 */
			portrait,
			owner: mayManage ? editing() : null
		};
	}

	// One query for every stack, rather than one per collection.
	const rows = listForCollections(visible.map((c) => c.id));

	const byCollection = new Map<string, typeof rows>();
	for (const row of rows) {
		const list = byCollection.get(row.collectionId) ?? [];
		list.push(row);
		byCollection.set(row.collectionId, list);
	}

	const stacks = visible
		.map((collection) => {
			const owned = byCollection.get(collection.id) ?? [];

			/**
			 * The stack shows the grid's opening photographs, in the grid's own
			 * order — no cover-first reshuffle.
			 *
			 * Leading with the cover meant the stack and the grid disagreed about
			 * order whenever the cover wasn't already first, so opening a collection
			 * visibly rearranged the photographs even though each one flew to the
			 * right place. Artists control the face of a collection by ordering it;
			 * `coverPhotoId` remains for social preview images.
			 */
			const ordered = owned;

			return {
				id: collection.id,
				slug: collection.slug,
				title: collection.title,
				description: collection.description,
				visibility: collection.visibility,
				hasPassword: !!collection.passwordHash,
				photographs: owned.filter((p) => p.status === 'ready' && p.kind === 'photo').length,
				videos: owned.filter((p) => p.status === 'ready' && p.kind === 'video').length,
				/**
				 * Owner-only progress. Counted from rows already in memory, so this
				 * costs nothing, and without it a collection whose photographs are
				 * still being processed looks simply broken to the person who just
				 * uploaded them.
				 */
				pendingCount: mayEdit
					? owned.filter((p) => p.status === 'pending' || p.status === 'processing').length
					: 0,
				failedCount: mayEdit ? owned.filter((p) => p.status === 'failed').length : 0,
				stack: toPhotoViews(ordered.slice(0, STACK_DEPTH), collection)
			};
		})
		/**
		 * A collection with nothing processed yet has no stack to show a visitor.
		 * The owner still sees it, otherwise a collection they just created would
		 * vanish the moment it was made and there would be no way back to it.
		 */
		.filter((c) => mayEdit || c.stack.length > 0);

	return {
		profile: profile ?? null,
		collections: stacks,
		mayEdit,
		portrait,
		/**
		 * Everything the inline editors need, and nothing a visitor would receive.
		 * Gated on ownership rather than merely hidden in the markup, so the
		 * anonymous payload doesn't grow and the portrait candidate list — which
		 * names photographs — never reaches anyone else.
		 */
		owner: mayManage ? editing() : null
	};
};

/**
 * The artist page edits itself.
 *
 * Named actions here rather than JSON endpoints, because `fail()` /
 * `form?.message` / `use:enhance` is the pattern the whole app already uses and
 * it keeps working with JavaScript off. Each action calls a guard itself:
 * actions run *before* loads, so nothing the load checked can be relied on.
 */
export const actions: Actions = {
	createCollection: async ({ locals, request, url }) => {
		const user = requireEditor(locals, url.pathname);
		const data = await request.formData();

		try {
			const created = createCollection(user, String(data.get('title') ?? ''));

			/**
			 * Returned rather than redirected to.
			 *
			 * Creating used to jump straight into the empty collection. It now puts
			 * a tile at the top of the gallery with its name ready to be typed
			 * over, so the artist stays where they are — and without JavaScript the
			 * same response simply re-renders the page with the new collection on
			 * it, which is a reasonable outcome rather than a broken one.
			 */
			return { scope: 'create', ...created };
		} catch (err) {
			if (err instanceof CollectionInputError) {
				return fail(400, { scope: 'create', message: err.message });
			}
			throw err;
		}
	},

	trashCollection: async ({ locals, request, url }) => {
		const user = requireEditor(locals, url.pathname);
		const id = String((await request.formData()).get('id') ?? '');

		const trashed = trash(user.id, id);
		if (!trashed)
			return fail(404, { scope: 'trash', message: 'That collection no longer exists.' });

		return { scope: 'trash', trashed: trashed.title };
	},

	setVisibility: async ({ locals, request, url }) => {
		const user = requireEditor(locals, url.pathname);
		const data = await request.formData();

		try {
			const result = setVisibility(
				user,
				String(data.get('id') ?? ''),
				String(data.get('visibility') ?? '') as Visibility
			);
			return { scope: 'visibility', ...result };
		} catch (err) {
			if (err instanceof CollectionInputError) {
				return fail(400, { scope: 'visibility', message: err.message });
			}
			throw err;
		}
	},

	reorderCollection: async ({ locals, request, url }) => {
		const user = requireEditor(locals, url.pathname);
		const data = await request.formData();
		const orNull = (v: FormDataEntryValue | null) => {
			const s = String(v ?? '');
			return s === '' ? null : s;
		};

		try {
			// In one transaction, so a refused move does not leave the gallery
			// switched to custom order.
			const result = db.transaction((tx) =>
				reorderCollection(
					user,
					String(data.get('id') ?? ''),
					orNull(data.get('before')),
					orNull(data.get('after')),
					tx
				)
			);
			return { scope: 'reorder', ...result };
		} catch (err) {
			if (err instanceof CollectionInputError) {
				return fail(400, { scope: 'reorder', message: err.message });
			}
			throw err;
		}
	},

	renameCollection: async ({ locals, request, url }) => {
		const user = requireEditor(locals, url.pathname);
		const data = await request.formData();

		try {
			const result = renameCollection(
				user,
				String(data.get('id') ?? ''),
				String(data.get('title') ?? '')
			);
			return { scope: 'rename', ...result };
		} catch (err) {
			if (err instanceof CollectionInputError) {
				return fail(400, { scope: 'rename', message: err.message });
			}
			throw err;
		}
	},

	profile: async ({ locals, request, url }) => {
		const user = requireAdmin(locals, url.pathname);
		const data = await request.formData();

		try {
			saveProfile(user, data);
		} catch (err) {
			if (err instanceof ProfileInputError) {
				return fail(400, { scope: 'profile', message: err.message });
			}
			throw err;
		}

		return { scope: 'profile', saved: true };
	}
};
