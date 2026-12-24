import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireEditor, requireOwnedCollection } from '$lib/server/guards';

/**
 * Where a collection's settings used to be, for whoever bookmarked it.
 *
 * Signed in only, like the page it replaces: answering with an address would
 * otherwise tell anybody with an id what the collection is called.
 */
export const GET: RequestHandler = ({ locals, params, url }) => {
	const user = requireEditor(locals, url.pathname);
	redirect(303, `/c/${requireOwnedCollection(user.id, params.id).slug}?settings`);
};
