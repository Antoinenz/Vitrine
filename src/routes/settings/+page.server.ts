import { fail } from '@sveltejs/kit';
import { asc } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';
import { db } from '$lib/server/db';
import { collections, legalPages, LEGAL_SLUGS, type LegalSlug } from '$lib/server/db/schema';
import { requireAdmin, requireOwner } from '$lib/server/guards';
import {
	changeRole,
	invite,
	listInvites,
	listPeople,
	PeopleInputError,
	removePerson,
	withdrawInvite
} from '$lib/server/actions/people';
import { TEMPLATES } from '$lib/legal';
import {
	findWatermark,
	removeWatermark,
	saveWatermark,
	WatermarkInputError
} from '$lib/server/marks';
import { listForOwner } from '$lib/server/collections';
import { markingLeft, schedule } from '$lib/server/images/worker';
import { moveOriginals, stopMoving, whereOriginalsAre } from '$lib/server/moving';
import { loadProfile, saveFooter, ProfileInputError, LICENCES } from '$lib/server/actions/profile';

/**
 * Site settings: everything that belongs to the site rather than to a
 * photograph, a collection or the artist's introduction.
 *
 * Mostly that means the footer and the legal pages, which is why it is reached
 * from the footer. And the watermark, because there is one for the whole site,
 * however many collections use it.
 * And who else may work on it, which only the owner sees.
 *
 * A page rather than a modal, unlike the profile and collection editors. Those
 * edit something you can see behind them, and being able to watch the change
 * land is the point. Nothing here has that property: the legal pages are
 * separate documents, and the footer is one strip repeated on every page.
 */

const TITLES: Record<LegalSlug, string> = {
	terms: 'Terms of use',
	privacy: 'Privacy'
};

function people<T extends object | void>(change: () => T) {
	try {
		return { scope: 'people', saved: true, ...change() };
	} catch (err) {
		if (err instanceof PeopleInputError) {
			return fail(400, { scope: 'people', message: err.message });
		}
		throw err;
	}
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requireAdmin(locals, url.pathname);
	const isOwner = locals.user!.role === 'owner';

	const profile = loadProfile(user.id);
	const stored = db.select().from(legalPages).all();
	const siteName = profile.displayName || 'this site';

	const watermark = findWatermark(user.id);

	return {
		profile,
		people: isOwner ? { accounts: listPeople(), invites: listInvites() } : null,
		watermark: watermark
			? {
					text: watermark.text,
					image: `data:image/png;base64,${watermark.image.toString('base64')}`,
					position: watermark.position,
					size: watermark.size,
					opacity: watermark.opacity
				}
			: null,
		watermarked: listForOwner(user.id, asc(collections.title)).filter((c) => c.watermark).length,
		marking: markingLeft({ ownerId: user.id }),
		originals: await whereOriginalsAre(),
		licences: LICENCES,
		pages: LEGAL_SLUGS.map((slug) => {
			const row = stored.find((p) => p.slug === slug);
			return {
				slug,
				title: row?.title ?? TITLES[slug],
				content: row?.content ?? '',
				published: !!row?.content.trim(),
				// Offered in the editor rather than saved, so nothing is published
				// until the operator has read it.
				template: TEMPLATES[slug].replaceAll('{{SITE}}', siteName)
			};
		})
	};
};

export const actions: Actions = {
	invite: async ({ locals, request, url }) => {
		requireOwner(locals, url.pathname);
		const role = String((await request.formData()).get('role') ?? '');
		return people(() => ({ link: `${url.origin}/join/${invite(role)}` }));
	},

	withdrawInvite: async ({ locals, request, url }) => {
		requireOwner(locals, url.pathname);
		const id = String((await request.formData()).get('id') ?? '');
		return people(() => withdrawInvite(id));
	},

	changeRole: async ({ locals, request, url }) => {
		requireOwner(locals, url.pathname);
		const data = await request.formData();
		return people(() => changeRole(String(data.get('id') ?? ''), String(data.get('role') ?? '')));
	},

	removePerson: async ({ locals, request, url }) => {
		requireOwner(locals, url.pathname);
		const id = String((await request.formData()).get('id') ?? '');
		return people(() => removePerson(id));
	},

	watermark: async ({ locals, request, url }) => {
		const user = requireAdmin(locals, url.pathname);
		try {
			await saveWatermark(user, await request.formData());
		} catch (err) {
			if (err instanceof WatermarkInputError) {
				return fail(400, { scope: 'watermark', message: err.message });
			}
			throw err;
		}

		// The photographs that carry the old one find out by being looked for.
		schedule();
		return { scope: 'watermark', saved: true };
	},

	removeWatermark: async ({ locals, url }) => {
		removeWatermark(requireAdmin(locals, url.pathname));
		schedule();
		return { scope: 'watermark', saved: true };
	},

	moveOriginals: async ({ locals, request, url }) => {
		requireAdmin(locals, url.pathname);
		const to = (await request.formData()).get('to');
		if (to === 'away' || to === 'back') moveOriginals(to);
		else stopMoving();
	},

	footer: async ({ locals, request, url }) => {
		const user = requireAdmin(locals, url.pathname);
		const data = await request.formData();

		try {
			saveFooter(user, data);
		} catch (err) {
			if (err instanceof ProfileInputError) {
				return fail(400, { scope: 'footer', message: err.message });
			}
			throw err;
		}

		return { scope: 'footer', saved: true };
	},

	savePage: async ({ locals, request, url }) => {
		requireAdmin(locals, url.pathname);
		const data = await request.formData();

		const slug = String(data.get('slug') ?? '') as LegalSlug;
		if (!(LEGAL_SLUGS as readonly string[]).includes(slug)) {
			return fail(400, { scope: 'page', message: 'Unknown page.' });
		}

		const title = String(data.get('title') ?? '').trim() || TITLES[slug];
		const content = String(data.get('content') ?? '').slice(0, 40_000);

		const values = { title, content, updatedAt: new Date() };
		db.insert(legalPages)
			.values({ slug, ...values })
			.onConflictDoUpdate({ target: legalPages.slug, set: values })
			.run();

		return { scope: 'page', saved: slug };
	}
};
