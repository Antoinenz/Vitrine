import { redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { LayoutServerLoad } from './$types';
import { galleryOwner } from '$lib/server/owner';
import { db } from '$lib/server/db';
import { profiles, legalPages } from '$lib/server/db/schema';
import { DEFAULTS, resolveMotion } from '$lib/motion/tuning';
import { atLeast } from '$lib/roles';
import { findPortrait } from '$lib/server/portrait';

/**
 * Supplies the artist's accent colour to every page.
 *
 * Loaded once in the root layout rather than per page, so the colour is present
 * in the first server-rendered HTML — set later from a page load, links would
 * visibly change colour after hydration.
 */
export const load: LayoutServerLoad = async ({ locals, url }) => {
	/**
	 * The bootstrap-password pin, for ordinary browsing.
	 *
	 * `requireOwner` covers every owner-only load and action, but signing in and
	 * then simply looking at the gallery runs neither. Without this, an account
	 * still on its compose-file password could browse indefinitely and never be
	 * asked to change it.
	 *
	 * `/logout` must stay reachable, or the only way out of the pin is deleting a
	 * cookie by hand.
	 */
	if (
		locals.user?.mustChangePassword &&
		url.pathname !== '/password' &&
		url.pathname !== '/logout'
	) {
		redirect(303, '/password');
	}

	const owner = galleryOwner();
	if (!owner) {
		return {
			accentColor: null,
			artistName: '',
			legal: [],
			licence: null,
			footerNote: '',
			footerLinks: [],
			hasPortrait: false,
			mayEdit: false,
			mayManage: false,
			motion: DEFAULTS
		};
	}

	const profile = db
		.select({
			accentColor: profiles.accentColor,
			displayName: profiles.displayName,
			licence: profiles.licence,
			footerNote: profiles.footerNote,
			footerLinks: profiles.footerLinks,
			motion: profiles.motion
		})
		.from(profiles)
		.where(eq(profiles.userId, owner.id))
		.get();

	/**
	 * Only pages with content are advertised, so the footer never links to a
	 * page the operator hasn't written.
	 */
	const legal = db
		.select({ slug: legalPages.slug, title: legalPages.title, content: legalPages.content })
		.from(legalPages)
		.all()
		.filter((p) => p.content.trim())
		.map(({ slug, title }) => ({ slug, title }));

	return {
		accentColor: profile?.accentColor ?? null,
		artistName: profile?.displayName ?? '',
		legal,
		licence: profile?.licence ?? null,
		footerNote: profile?.footerNote ?? '',
		footerLinks: profile?.footerLinks ?? [],
		/**
		 * A boolean, not the id: the icon lives at a fixed path, so the page has no
		 * use for the photo id and nothing is gained by publishing it here.
		 */
		hasPortrait: findPortrait(owner.id) !== null,
		/**
		 * A boolean, never the id or email: the footer only needs to know whether
		 * to offer *Sign in* or *Sign out*.
		 *
		 * Note this makes the root layout's response vary by session. Nothing
		 * caches HTML here, but a reverse proxy put in front of the app later
		 * would need to know that.
		 */
		mayEdit: !!locals.user,
		/** The profile, the site settings, and deleting for good. */
		mayManage: !!locals.user && atLeast(locals.user.role, 'admin'),
		/**
		 * Resolved, not the stored overrides: every page needs the full set, and
		 * resolving here means a bad stored value is repaired before it reaches a
		 * browser. A visitor gets these too — how the gallery moves is part of the
		 * gallery.
		 */
		motion: resolveMotion(profile?.motion)
	};
};
