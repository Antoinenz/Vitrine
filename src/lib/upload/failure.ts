/**
 * What to do about an upload that did not work.
 *
 * Apart from the queue because it is all decisions and no browser, and which
 * decision is made is the difference between a photograph that arrives late and
 * one the artist finds missing a month later.
 */

export type Next =
	/** The server is not there. Nobody's fault; carry on when it is. */
	| { then: 'wait' }
	/** Something passing. Try this one again shortly. */
	| { then: 'again'; delay: number }
	/** It would be the same for every other file, so stop asking. */
	| { then: 'stop'; reason: string; signedOut: boolean }
	/** This file did not make it. `final` when sending it again cannot help. */
	| { then: 'fail'; reason: string; final: boolean };

/** Malformed, already taken, too large, not a photograph we can read. */
const FINAL = new Set([400, 409, 413, 415]);

/** Tries for one file, with the server there and answering every time. */
const MAX_ATTEMPTS = 5;

/**
 * @param answer the reply, with status 0 for none at all
 * @param attempts how often it had already failed before this
 * @param reachable whether the server answers something simpler
 */
export function afterFailure(
	answer: { status: number; message?: string },
	attempts: number,
	reachable: boolean
): Next {
	const { status, message } = answer;

	// The endpoint replies 401 rather than redirecting to the login form, so a
	// session that ran out is recognisable here.
	if (status === 401) {
		return { then: 'stop', reason: 'You have been signed out.', signedOut: true };
	}
	if (status === 507) {
		return {
			then: 'stop',
			reason: message ?? 'The server’s disk is full',
			signedOut: false
		};
	}

	// About this file, or about where it is going. Asking again by ourselves gets
	// the same answer, but only the file itself is beyond the artist's help: a
	// collection can come back out of the trash.
	if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
		return { then: 'fail', reason: message ?? refusal(status), final: FINAL.has(status) };
	}

	if (!reachable) return { then: 'wait' };

	if (attempts + 1 >= MAX_ATTEMPTS) {
		return {
			then: 'fail',
			reason: status === 0 ? 'The connection kept dropping' : `The server failed (${status})`,
			final: false
		};
	}
	return { then: 'again', delay: 1000 * 2 ** attempts };
}

function refusal(status: number): string {
	// From a proxy in front of the gallery, which has a limit of its own and no
	// way of saying so in our words.
	if (status === 413) return 'Too large to be accepted';
	return `Upload failed (${status})`;
}
