import { redirect, error } from '@sveltejs/kit';
import { findOwnedById, findBySlug } from './collections';
import { galleryOwner } from './owner';
import { atLeast, type Role } from '../roles';
import type { Collection, User } from './db/schema';

/**
 * Authorisation helpers for anything that takes an account.
 *
 * Every such load function and action goes through these rather than
 * checking `locals.user` inline. Centralising it means a new route can't
 * accidentally ship without a check, and the redirect behaviour stays
 * consistent — which matters more now that editing happens inline on public
 * pages, where an unguarded action would sit next to unguarded public code.
 */

/** Reachable while the account is pinned to a password change. */
const PASSWORD_EXEMPT = new Set(['/password', '/logout']);

/**
 * Requires somebody to be signed in, redirecting to the login page otherwise.
 *
 * The current path is passed as `next` so they land back where they were trying to
 * go after signing in, rather than being dumped on a dashboard.
 *
 * Returns their own account. For anything to do with the gallery use one of the
 * others, which return whose gallery it is.
 */
export function requireAccount(locals: App.Locals, pathname?: string): User {
	if (!locals.user) {
		const next = pathname ? `?next=${encodeURIComponent(pathname)}` : '';
		redirect(303, `/login${next}`);
	}

	// A bootstrap password from an env file or compose config shouldn't stay
	// usable, so the account is pinned to the change screen until it's rotated.
	if (locals.user.mustChangePassword && !(pathname && PASSWORD_EXEMPT.has(pathname))) {
		redirect(303, '/password');
	}

	return locals.user;
}

/**
 * Whose gallery an account works on, if it may do what `needed` does.
 *
 * Every query for something to edit is scoped to an owner, and everything has the
 * same one. So what the guards hand back is the owner, whoever is asking. Handing
 * back the asker would find an editor nothing at all.
 */
function galleryFor(account: User, needed: Role): User {
	if (!atLeast(account.role, needed)) error(403, 'Your account may not change this');
	return galleryOwner() ?? error(404);
}

/** Collections, photographs, and moving either to the trash. */
export const requireEditor = (locals: App.Locals, pathname?: string) =>
	galleryFor(requireAccount(locals, pathname), 'editor');

/** The site itself, and whatever cannot be undone. */
export const requireAdmin = (locals: App.Locals, pathname?: string) =>
	galleryFor(requireAccount(locals, pathname), 'admin');

/** Who else has an account. */
export const requireOwner = (locals: App.Locals, pathname?: string) =>
	galleryFor(requireAccount(locals, pathname), 'owner');

/**
 * The same for an endpoint, replying rather than redirecting.
 *
 * A 303 is right for a page — the browser follows it and the login form is there.
 * It is wrong for `fetch`/XHR: the redirect is followed transparently, `/login`
 * renders fine, and the caller sees **200 with an HTML body**. The uploader checks
 * only the status code, so an expired session would look like a successful upload
 * of every file, with nothing appearing in the collection afterwards.
 *
 * So endpoints get a status their caller can actually act on.
 */
export function requireApi(locals: App.Locals, needed: Role): User {
	if (!locals.user) error(401, 'Not signed in');
	if (locals.user.mustChangePassword) error(403, 'Password change required');
	return galleryFor(locals.user, needed);
}

/**
 * Loads a collection the given user owns, or 404s.
 *
 * Deliberately 404 rather than 403: replying "forbidden" would confirm that a
 * collection with this id exists, which leaks the existence of private work to
 * anyone probing ids.
 */
export function requireOwnedCollection(userId: string, collectionId: string): Collection {
	const collection = findOwnedById(userId, collectionId);
	if (!collection) error(404, 'Collection not found');
	return collection;
}

/**
 * The same, addressed by slug.
 *
 * Inline editing works from the public URL, where the slug is what the artist
 * is looking at — the id never appears. Slugs are unique per owner, so scoping
 * the lookup by owner is what makes this unambiguous.
 */
export function requireOwnedCollectionBySlug(userId: string, slug: string): Collection {
	const collection = findBySlug(userId, slug);
	if (!collection) error(404, 'Collection not found');
	return collection;
}
