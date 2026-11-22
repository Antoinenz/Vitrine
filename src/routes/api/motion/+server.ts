import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db';
import { profiles } from '$lib/server/db/schema';
import { requireOwnerApi } from '$lib/server/guards';
import { overridesOf, resolveMotion } from '$lib/motion/tuning';

/**
 * Saves the motion customiser's values.
 *
 * JSON rather than a form action: the panel is a live editor, not a form, and
 * saving must not navigate or reload the page out from under someone mid-tune.
 * Cross-site requests cannot reach it — a JSON body is not one a plain HTML
 * form can send, so a browser preflights it, and nothing here answers one.
 *
 * Whatever arrives is run through `resolveMotion`, so the stored row can only
 * ever hold known keys with in-range values, and then reduced to the overrides.
 * The response is the resolved set, which is what the panel adopts as saved.
 */
export const PUT: RequestHandler = async ({ locals, request }) => {
	const user = requireOwnerApi(locals);

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		error(400, 'Expected JSON');
	}

	const values = resolveMotion(body);
	const motion = overridesOf(values);
	// Upserted, as the profile editor does: a fresh install has no profile row
	// until something is first saved to it.
	db.insert(profiles)
		.values({ userId: user.id, motion })
		.onConflictDoUpdate({ target: profiles.userId, set: { motion } })
		.run();

	return json(values);
};
