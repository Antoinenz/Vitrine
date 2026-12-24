import { eq } from 'drizzle-orm';
import { db } from '../db';
import {
	METADATA_FIELDS,
	profiles,
	type Collection,
	type User,
	type Visibility
} from '../db/schema';
import { VISIBILITIES } from '$lib/visibility';
import { slugify, uniqueSlug, isReservedSlug } from '../slug';
import { hashPassword } from '../auth';
import { keyBetween, keysAfter } from '../sort-key';
import { collectionOrder } from '../collection-order';
import {
	slugTaken,
	firstSortKey,
	findOwnedById,
	listForOwner,
	updateCollection,
	type Runner
} from '../collections';
import { insertCollection } from '../collections';
import { countForCollection } from '../photo-store';

/**
 * Collection operations, independent of any route.
 *
 * Creating one now happens from the artist page rather than a separate list
 * screen, and the same logic will be wanted elsewhere; keeping it here means
 * the route action is a thin wrapper that only decides what to do with the
 * result.
 */

/** Thrown for anything the artist can fix by editing the form. */
export class CollectionInputError extends Error {}

/** What a collection is called before the artist has called it anything. */
export const DEFAULT_TITLE = 'New collection';

/**
 * Creates an empty collection.
 *
 * Returns the id as well as the slug, because the artist page now names the
 * collection in place rather than navigating to it: the id is what identifies
 * the tile whose title should open for editing.
 *
 * An empty title is no longer an error. Creating is a single click that puts a
 * tile on the page with its name selected, exactly as a file manager makes a
 * folder called "New folder" — so there is a default to fall back to, and
 * pressing Enter immediately is a choice rather than a mistake.
 */
export function createCollection(
	user: User,
	title: string
): { id: string; slug: string; title: string } {
	const trimmed = title.trim() || DEFAULT_TITLE;
	if (trimmed.length > 200) throw new CollectionInputError('That title is too long.');

	let slug = '';
	const id = crypto.randomUUID();

	db.transaction((tx) => {
		// Uniqueness is checked inside the transaction that inserts, so two
		// simultaneous creates can't settle on the same slug.
		slug = uniqueSlug(trimmed, (candidate) => slugTaken(user.id, candidate, { runner: tx }));

		// New collections go to the top: it's the one you just made and want to
		// start filling.
		const first = { sortKey: firstSortKey(user.id, tx) };

		insertCollection(
			{
				id,
				ownerId: user.id,
				slug,
				title: trimmed,
				sortKey: keyBetween(null, first.sortKey),
				/**
				 * `datedAt` is deliberately left null.
				 *
				 * It is an override, not a stamp. Ordering falls back to the capture
				 * dates of the photographs, and a date written here at creation would
				 * outrank those forever — every collection would sort by the day it
				 * happened to be made rather than by when the work was shot.
				 */
				// Private until the artist decides otherwise — publishing should be a
				// deliberate act, not the default for an empty collection.
				visibility: 'private'
			},
			tx
		);
	});

	return { id, slug, title: trimmed };
}

/**
 * Renames a collection in place, and moves its address with it only while that
 * is safe.
 *
 * ## When the address follows the name
 *
 * A file manager renames the folder and its path together. A gallery cannot
 * always do that: the address is what an artist sends a client, and silently
 * changing it turns a shared link into a 404 — the kind of breakage nobody
 * discovers until someone else does.
 *
 * So the slug moves only when both are true:
 *
 * - **The collection has no photographs.** There is nothing at that address
 *   worth linking to; the page reads "still being prepared".
 * - **The slug still matches the old title.** If they differ, the artist set
 *   the address by hand on the collection's own page, and that is a decision to
 *   respect rather than overwrite.
 *
 * Which covers the case this exists for — create, name it, then upload — and
 * leaves every established collection's address exactly where it was.
 * Deliberate address changes stay on the collection's settings page, where the
 * field is visible and the consequence can be spelled out.
 */
export function renameCollection(
	user: User,
	id: string,
	title: string,
	runner: Runner = db
): { slug: string; renamed: boolean } {
	const trimmed = title.trim() || DEFAULT_TITLE;
	if (trimmed.length > 200) throw new CollectionInputError('That title is too long.');

	const collection = findOwnedById(user.id, id, runner);
	if (!collection) throw new CollectionInputError('That collection no longer exists.');

	const count = countForCollection(id, runner);

	/**
	 * Whether the address was chosen by the artist or generated from the title.
	 *
	 * Not simply `slug === slugify(title)`, because `uniqueSlug` appends `-2`,
	 * `-3` when the obvious address is already taken. Making two collections
	 * without naming the first leaves the second at `new-collection-2`, which is
	 * every bit as automatic as `new-collection` — and treating it as
	 * hand-chosen would strand it there, titled one thing and addressed another.
	 */
	const base = slugify(collection.title);
	const suffixed = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+$`);
	const untouchedAddress =
		base !== '' && (collection.slug === base || suffixed.test(collection.slug));
	let slug = collection.slug;

	if (count === 0 && untouchedAddress) {
		const wanted = slugify(trimmed);
		// A title that slugifies to nothing at all, or to a reserved word, leaves
		// the address alone rather than inventing one.
		if (wanted && !isReservedSlug(wanted)) {
			slug = uniqueSlug(trimmed, (candidate) =>
				slugTaken(user.id, candidate, { exceptId: id, runner })
			);
		}
	}

	updateCollection(id, { title: trimmed, slug }, runner);
	return { slug, renamed: slug !== collection.slug };
}

/** `publishedAt` for a collection about to have this visibility. See `setVisibility`. */
function publishedAt(collection: Collection, visibility: Visibility): Date | null {
	return visibility === 'private' ? null : (collection.publishedAt ?? new Date());
}

/** A `<input type="date">`, which sends nothing at all when it is empty. */
function dateFrom(value: string): Date | null {
	if (!value) return null;
	const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
	if (!date || Number.isNaN(date.getTime())) throw new CollectionInputError('That is not a date.');
	return date;
}

/**
 * Saves everything in a collection's settings.
 *
 * The form always sends all of it, so an absent checkbox means "off" rather than
 * "leave alone". The password is the exception: it is stored as a hash and cannot
 * be shown back, so an empty field has to mean that nothing was typed.
 *
 * The address is whatever the artist put in the field, never worked out again
 * from the title. Renaming must not break a link that has already been sent.
 */
export async function saveSettings(
	user: User,
	id: string,
	data: FormData,
	database: typeof db = db
): Promise<{ slug: string }> {
	const text = (name: string) => String(data.get(name) ?? '').trim();
	const on = (name: string) => data.get(name) === 'on';

	const title = text('title');
	if (!title) throw new CollectionInputError('The collection needs a title.');
	if (title.length > 200) throw new CollectionInputError('That title is too long.');

	const visibility = (text('visibility') || 'private') as Visibility;
	if (!VISIBILITIES.has(visibility)) throw new CollectionInputError('Unknown visibility.');

	const password = String(data.get('password') ?? '');
	if (password && password.length < 6) {
		throw new CollectionInputError('Use at least 6 characters for a share password.');
	}
	// Before the transaction, because it takes a while and transactions cannot wait.
	const passwordHash = password ? await hashPassword(password) : null;

	const datedAt = dateFrom(text('datedAt'));

	return database.transaction((tx) => {
		const collection = findOwnedById(user.id, id, tx);
		if (!collection) throw new CollectionInputError('That collection no longer exists.');

		const slug = slugify(text('slug') || title) || collection.slug;
		if (isReservedSlug(slug)) {
			throw new CollectionInputError(`"${slug}" is reserved. Choose another address.`);
		}
		if (slugTaken(user.id, slug, { exceptId: id, runner: tx })) {
			throw new CollectionInputError(`Another collection already uses /c/${slug}.`);
		}

		updateCollection(
			id,
			{
				title,
				slug,
				description: text('description').slice(0, 2000),
				visibility,
				publishedAt: publishedAt(collection, visibility),
				datedAt,
				downloadsEnabled: on('downloadsEnabled'),
				zipEnabled: on('zipEnabled'),
				stripExifOnDownload: on('stripExifOnDownload'),
				watermark: on('watermark'),
				// Only known fields are stored, so a crafted form cannot add a key that
				// later slips through the allow-list.
				metadataFields: METADATA_FIELDS.filter((f) => data.getAll('metadataFields').includes(f)),
				...(passwordHash ? { passwordHash } : on('clearPassword') ? { passwordHash: null } : {})
			},
			tx
		);
		return { slug };
	});
}

/**
 * Changes a collection's visibility, keeping `publishedAt` honest.
 *
 * The stamp records when the work was first shared, so it is set on the way out
 * of private and left alone afterwards — going public, then unlisted, then
 * public again should not rewrite the date the work was published. Returning to
 * private clears it, because at that point nothing has been published.
 */
export function setVisibility(user: User, id: string, visibility: Visibility, runner: Runner = db) {
	if (!VISIBILITIES.has(visibility)) throw new CollectionInputError('Unknown visibility.');

	const collection = findOwnedById(user.id, id, runner);
	if (!collection) throw new CollectionInputError('That collection no longer exists.');

	updateCollection(id, { visibility, publishedAt: publishedAt(collection, visibility) }, runner);

	return { visibility };
}

/**
 * Moves a collection between two others.
 *
 * `before` and `after` are the neighbours it should end up between, either of
 * which may be null at the ends of the list. A fractional key means one row is
 * rewritten rather than the whole gallery renumbered.
 *
 * ## Why this also changes a setting
 *
 * The gallery sorts by capture date unless the artist has chosen custom order,
 * and `sortKey` was written once at creation and never read. So dragging while
 * in date order would rewrite a key nothing consults: the tile would snap back
 * and the page would look broken, with nothing to see in any log.
 *
 * Rather than refuse the drag, or leave it silently ineffective, the first one
 * switches the gallery to custom order and says so. Dragging should do what it
 * appears to do; being told why the whole gallery just changed is the price,
 * and it is a fair one.
 */
export function reorderCollection(
	user: User,
	id: string,
	beforeId: string | null,
	afterId: string | null,
	runner: Runner = db
): { switchedToCustom: boolean } {
	if (!findOwnedById(user.id, id, runner)) {
		throw new CollectionInputError('That collection no longer exists.');
	}

	const profile = runner
		.select({ order: profiles.collectionOrder })
		.from(profiles)
		.where(eq(profiles.userId, user.id))
		.get();

	const switchedToCustom = profile?.order !== 'custom';

	/** Gives every collection a fresh key, in the order given. */
	const renumber = (shown: Collection[]) => {
		const keys = keysAfter(null, shown.length);
		shown.forEach((c, i) => updateCollection(c.id, { sortKey: keys[i] }, runner));
	};

	if (switchedToCustom) {
		/**
		 * Freeze the order that is on screen before honouring `sortKey`.
		 *
		 * `sortKey` was written once at creation and never read, because the
		 * gallery sorted by date — so the keys describe the order the collections
		 * were *made* in, which is usually nothing like the order being looked at.
		 * Switching to custom order without this makes the first drag reshuffle
		 * the whole gallery into an arrangement the artist never chose, with one
		 * tile moved somewhere inside it.
		 *
		 * It was visible immediately when tried: dragging one collection sent an
		 * unrelated one from fifth place to first.
		 *
		 * So the keys are seeded from what is currently displayed. The switch then
		 * changes nothing except the tile that was actually dragged.
		 */
		// `collectionOrder('date')` rather than a copy of it: one definition of
		// what the default order is.
		renumber(listForOwner(user.id, collectionOrder('date'), runner));

		runner
			.update(profiles)
			.set({ collectionOrder: 'custom' })
			.where(eq(profiles.userId, user.id))
			.run();
	}

	const keyOf = (neighbour: string | null) =>
		neighbour ? (findOwnedById(user.id, neighbour, runner)?.sortKey ?? null) : null;

	/**
	 * Two neighbours with the same key leave no room between them, and no amount
	 * of reloading would make any. Numbered afresh, in the order already shown.
	 */
	const clash = keyOf(beforeId);
	if (clash !== null && clash === keyOf(afterId)) {
		renumber(listForOwner(user.id, collectionOrder('custom'), runner));
	}

	// Read after any seeding, since that rewrote every key.
	const before = keyOf(beforeId);
	const after = keyOf(afterId);
	if (before !== null && after !== null && before >= after) {
		throw new CollectionInputError('That order is out of date. Reload and try again.');
	}

	updateCollection(id, { sortKey: keyBetween(before, after) }, runner);

	return { switchedToCustom };
}
