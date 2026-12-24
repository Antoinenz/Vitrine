import { fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';
import { db } from '$lib/server/db';
import { profiles } from '$lib/server/db/schema';
import { accept, findInvite, MIN_PASSWORD, PeopleInputError } from '$lib/server/actions/people';
import { createSession, generateSessionToken, setSessionCookie } from '$lib/server/auth';
import { galleryOwner } from '$lib/server/owner';
import { rateLimit, LIMITS } from '$lib/server/rate-limit';

/** Where an invitation leads: somebody choosing their own email and password. */
export const load: PageServerLoad = ({ params, locals, setHeaders }) => {
	// The address is a key until it has been used, and should not be passed on.
	setHeaders({ 'referrer-policy': 'no-referrer', 'cache-control': 'private, no-store' });

	const owner = galleryOwner();
	const profile = owner && db.select().from(profiles).where(eq(profiles.userId, owner.id)).get();
	return {
		role: findInvite(params.token),
		artist: profile?.displayName ?? '',
		signedInAs: locals.user?.email ?? null,
		minPassword: MIN_PASSWORD
	};
};

export const actions: Actions = {
	default: async (event) => {
		const data = await event.request.formData();
		const email = String(data.get('email') ?? '');
		const password = String(data.get('password') ?? '');

		// Hashing a password is slow on purpose, so not as often as anyone likes.
		const { limit, windowMs } = LIMITS.login;
		if (!rateLimit(`join:${event.getClientAddress()}`, limit, windowMs).allowed) {
			return fail(429, { email, message: 'Too many attempts. Try again in a few minutes.' });
		}
		if (password !== String(data.get('confirm') ?? '')) {
			return fail(400, { email, message: 'The two passwords don’t match.' });
		}

		let userId: string;
		try {
			userId = await accept(event.params.token, email, password);
		} catch (err) {
			if (err instanceof PeopleInputError) return fail(400, { email, message: err.message });
			throw err;
		}

		const token = generateSessionToken();
		const session = createSession(token, userId);
		setSessionCookie(event, token, session.expiresAt);
		redirect(303, '/');
	}
};
