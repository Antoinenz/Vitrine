import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireApi } from '$lib/server/guards';
import { startUpdate, updateStatus, UpdateError } from '$lib/server/updates';

/**
 * What version this is, whether there is a newer one, and how far along changing
 * to it is.
 *
 * Its own endpoint rather than part of the settings page's data, so that a slow
 * answer from GitHub never keeps the settings waiting.
 */
export const GET: RequestHandler = async ({ locals, url }) => {
	requireApi(locals, 'admin');
	return json(await updateStatus(url.searchParams.has('again')), {
		headers: { 'cache-control': 'no-store' }
	});
};

/** Starts the update. SvelteKit refuses this from any other site. */
export const POST: RequestHandler = async ({ locals, request, url }) => {
	requireApi(locals, 'admin');
	// Its own check covers only what an HTML form could send.
	const origin = request.headers.get('origin');
	if (origin !== url.origin) error(403, 'Not from here');

	try {
		await startUpdate();
	} catch (err) {
		if (err instanceof UpdateError) return json({ message: err.message }, { status: 409 });
		throw err;
	}
	return json(await updateStatus(), { status: 202 });
};
